#!/usr/bin/env node
'use strict';
/*
 * Build Integra's Windows installer: an NSIS setup that installs for the current user (no
 * administrator), x64, unsigned unless a certificate is configured for electron-builder.
 *
 *   npm run package:win -- <engine> <output-dir> [compact-model.gguf]
 *
 * <engine> is the integra-engine directory from engine/ops/package_runtime.py --platform windows
 * (integra-engine.exe, _internal/, models/, llama/x86_64/). Run on Windows x64.
 *
 * The app is assembled the way macOS's is (package-app.js): only the runtime modules, the
 * collaboration addons' prebuilds for win32-x64 alone, the engine and ripgrep as resources
 * outside ASAR so import-map paths keep working, English Chromium strings only, and the same
 * release fuses (no Node mode, no NODE_OPTIONS, no inspector), verified on the result.
 * electron-builder (pinned, like the Linux port's) writes the exe's icon and version, the
 * installer, the Start menu entry, the `.integraplan` association and `integra://`.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const pkg = require('../package.json');
const { runtimeModules, pruneNative, shipped } = require('./package-common');
const APP_ID = 'com.integra.gui';            // matches desktopOpen.js
// Preserve the existing NSIS install and upgrade entry when changing the Windows app identity.
const INSTALLER_GUID = 'd3273104-7c9b-56a8-8f90-57888e48967f';
const { COMPACT_DIR, COMPACT_NOTICES, bundledCompactModel } = require('../src/main/compactModel');
const { compactResources, verifyCompactModel, sha256 } = require('./compact-model-resource');

function parse(argv) {
  if (argv.length < 2 || argv.length > 3) throw new Error('Usage: npm run package:win -- <engine> <output-dir> [compact-model.gguf]');
  let engine = path.resolve(argv[0]);
  if (fs.statSync(engine).isFile()) engine = path.dirname(engine);
  return { engine, out: path.resolve(argv[1]), compactModel: argv[2] && path.resolve(argv[2]) };
}

function checkEngine(engine) {
  for (const file of ['integra-engine.exe', 'models/nli/weights.npz', 'models/arctic-xs/weights.npz', 'llama/x86_64/llama-server.exe']) {
    if (!fs.existsSync(path.join(engine, file))) throw new Error(`The engine has no ${file}; build it with engine/ops/package_runtime.py --platform windows`);
  }
}

/** A Windows .ico holding the brand mark as PNG images (Vista and later read PNG entries). */
function writeIco(destination) {
  const sizes = [16, 32, 64, 128, 256];
  const images = sizes.map(size => fs.readFileSync(path.join(root, `assets/brand/icon.iconset/icon_${size}x${size}.png`)));
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((png, i) => {
    const at = 6 + 16 * i, size = sizes[i];
    header.writeUInt8(size >= 256 ? 0 : size, at); header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt16LE(1, at + 4); header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8); header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  fs.writeFileSync(destination, Buffer.concat([header, ...images]));
}

/** The app directory electron-builder packs: the same files as the macOS app's Resources/app. */
function assembleApp(work, modules) {
  const app = path.join(work, 'app');
  fs.mkdirSync(app);
  for (const name of ['src', 'assets', 'plugins']) fs.cpSync(path.join(root, name), path.join(app, name), { filter: shipped, recursive: true });
  // electron-builder copies an app directory's production dependencies: name the runtime modules so.
  const versions = Object.fromEntries(modules.map(name => [name, require(path.join(root, 'node_modules', name, 'package.json')).version]));
  // `name` names the install folder (%LOCALAPPDATA%\\Programs\\Integra); Electron keys user data on productName.
  const manifest = { name: 'Integra', productName: pkg.productName, version: pkg.version, description: pkg.description,
    license: pkg.license, author: 'Integra contributors', main: pkg.main, dependencies: versions };
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  for (const name of modules) fs.cpSync(path.join(root, 'node_modules', name), path.join(app, 'node_modules', name), { recursive: true });
  pruneNative(path.join(app, 'node_modules'), 'x64', 'win32');
  return app;
}

async function verify(unpacked) {
  const exe = path.join(unpacked, 'Integra.exe');
  if (!fs.existsSync(exe)) throw new Error('electron-builder produced no Integra.exe');
  const { getCurrentFuseWire, FuseV1Options, FuseState } = await import('@electron/fuses');
  const wire = await getCurrentFuseWire(exe);
  for (const key of [FuseV1Options.RunAsNode, FuseV1Options.EnableNodeOptionsEnvironmentVariable, FuseV1Options.EnableNodeCliInspectArguments]) {
    if (wire[key] !== FuseState.DISABLE) throw new Error('Electron release fuse was not disabled: ' + key);
  }
  for (const file of ['resources/engine/integra-engine.exe', 'resources/engine/llama/x86_64/llama-server.exe',
    'resources/ripgrep/rg.exe', 'resources/ripgrep/LICENSE-MIT', 'resources/app/src/main/main.js',
    'resources/app/node_modules/@codemirror/view/package.json',
    ...COMPACT_NOTICES.map(name => `resources/${COMPACT_DIR}/${name}`)]) {
    if (!fs.existsSync(path.join(unpacked, file))) throw new Error(`The packaged app is missing ${file}`);
  }
  if (fs.existsSync(path.join(unpacked, 'resources/app.asar'))) throw new Error('Resources must stay outside ASAR (import-map paths)');
  const foreign = [];
  const walk = dir => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name === 'prebuilds') for (const p of fs.readdirSync(full)) { if (p !== 'win32-x64') foreign.push(path.join(full, p)); } else walk(full); }
  } };
  walk(path.join(unpacked, 'resources/app/node_modules'));
  if (foreign.length) throw new Error('Other platforms\' addons were packaged: ' + foreign.slice(0, 4).join(', '));
  await verifyCompactModel(bundledCompactModel(path.join(unpacked, 'resources')));
  return exe;
}

async function main() {
  if (process.platform !== 'win32' || os.arch() !== 'x64') throw new Error('Windows packaging runs on Windows x64');
  const { engine, out, compactModel } = parse(process.argv.slice(2));
  checkEngine(engine);
  const native = require('./assistant-resources').nativeResources(root, 'win32', 'x64');
  const rg = path.join(root, 'vendor/ripgrep');
  if (!fs.existsSync(path.join(rg, 'rg.exe'))) throw new Error('ripgrep is missing: npm run fetch-ripgrep -- --windows');
  if (!fs.existsSync(path.join(rg, 'LICENSE-MIT'))) throw new Error('ripgrep must ship with its licence');
  if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error('Output exists; choose a fresh directory');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-package-win-'));
  try {
    const compact = await compactResources(root, work, compactModel);
    const app = assembleApp(work, runtimeModules());
    const icon = path.join(work, 'integra.ico');
    writeIco(icon);
    const builder = require('electron-builder');
    await builder.build({
      targets: builder.Platform.WINDOWS.createTarget('nsis', builder.Arch.x64),
      projectDir: work,
      publish: 'never',
      config: {
        appId: APP_ID,
        productName: 'Integra',
        copyright: 'Integra contributors',
        electronVersion: require('electron/package.json').version,
        directories: { app, output: out, buildResources: work },
        asar: false,
        npmRebuild: false,
        nodeGypRebuild: false,
        electronLanguages: ['en-US'],
        extraResources: [...native, ...compact, { from: engine, to: 'engine' }, { from: rg, to: 'ripgrep' }],
        electronFuses: { runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false },
        protocols: [{ name: 'Integra shared-vault invitation', schemes: ['integra'] }],
        fileAssociations: [{ ext: 'integraplan', name: 'Integra plan', description: 'Integra plan', role: 'Viewer', icon }],
        win: { signExts: ['!claude.exe'], target: 'nsis', icon, executableName: 'Integra', signAndEditExecutable: true },
        nsis: {
          guid: INSTALLER_GUID,
          oneClick: true, perMachine: false, runAfterFinish: true,
          createDesktopShortcut: true, createStartMenuShortcut: true, shortcutName: 'Integra',
          menuCategory: 'Integra',
          installerIcon: icon, uninstallerIcon: icon, deleteAppDataOnUninstall: false,
          artifactName: 'Integra-Setup-${version}-x64.${ext}',
        },
        // Feed for installed copies' in-app updates (src/main/appUpdates.js): electron-builder then
        // writes latest.yml beside the installer and app-update.yml into resources. Nothing is uploaded.
        publish: require('../src/main/appUpdates').RELEASES,
      },
    });
    const exe = await verify(path.join(out, 'win-unpacked'));
    const setup = path.join(out, `Integra-Setup-${pkg.version}-x64.exe`);
    if (!fs.existsSync(setup)) throw new Error('electron-builder produced no installer');
    if (!fs.existsSync(path.join(out, 'latest.yml'))) throw new Error('electron-builder wrote no latest.yml');
    const digest = await sha256(setup);
    fs.writeFileSync(path.join(out, 'SHA256SUMS'), `${digest}  ${path.basename(setup)}\n`);
    console.log(`Integra.exe: ${exe}\nInstaller: ${setup} (${(fs.statSync(setup).size / 1048576).toFixed(0)} MB)\nsha256 ${digest}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.stack || error.message || error); process.exitCode = 1; });
