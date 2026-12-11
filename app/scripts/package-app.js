#!/usr/bin/env node
'use strict';
/*
 * Build a signed Integra.app and DMG for each kind of Mac: one for Apple silicon, one for Intel.
 * Two installers of roughly half the size each, rather than one universal app carrying both.
 *
 *   npm run package -- <engine> <output-dir> [--arch arm64|x64]                local test build
 *   npm run package -- <engine> <output-dir> --identity "Developer ID Application: NAME (TEAMID)"
 *                                            [--notarize <notarytool keychain profile>]
 *
 * <engine> is the universal engine directory (or its executable) from the harness's
 * ops/package_runtime.py, signed with the identifier ai.integra.engine and carrying its models.
 * It is embedded as it was signed — never re-signed here — so the GUI's copy and the TUI's are one
 * program to the Keychain; that is why it stays universal inside both installers.
 *
 * Only the app's runtime modules are copied (the CodeMirror closure), never build tools. Each
 * architecture's Electron of the installed version comes from @electron/get (cached after the
 * first download); ripgrep is thinned to that architecture. @electron/osx-sign signs inside-out
 * with the hardened runtime and build/app.entitlements, which grants only JIT. A local build
 * (identity "-") also needs library validation relaxed, since an ad-hoc signature has no Team ID;
 * that is refused with a real identity. Local builds do not open on other Macs and cannot be
 * notarized.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { declarePlanDocument } = require('./planDocument');
const { declareUrlScheme } = require('./urlScheme');

const root = path.resolve(__dirname, '..');
const pkg = require('../package.json');
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...opts });
const read = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const archs = file => { try { return read('/usr/bin/lipo', ['-archs', file]).trim().split(/\s+/).sort().join(' '); } catch { return ''; } };
// codesign prints its details on stderr.
/** Electron's name for each architecture -> the Mac it is for, and lipo's name for it. */
const KINDS = { arm64: { name: 'apple-silicon', lipo: 'arm64' }, x64: { name: 'intel', lipo: 'x86_64' } };
const signingIdentifier = file => /Identifier=(\S+)/.exec(spawnSync('/usr/bin/codesign', ['-dv', file], { encoding: 'utf8' }).stderr)?.[1];

function parse(argv) {
  const positional = [], opts = { identity: '-', notarize: null, archs: Object.keys(KINDS) };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--identity') opts.identity = argv[++i];
    else if (argv[i] === '--notarize') opts.notarize = argv[++i];
    else if (argv[i] === '--arch') opts.archs = [argv[++i]];
    else positional.push(argv[i]);
  }
  if (positional.length !== 2) throw new Error('Usage: npm run package -- <engine> <output-dir> [--arch arm64|x64] [--identity ID] [--notarize PROFILE]');
  if (!opts.archs.every(a => KINDS[a])) throw new Error('--arch is arm64 or x64');
  let engine = path.resolve(positional[0]);
  if (fs.statSync(engine).isFile()) engine = path.dirname(engine);
  if (opts.notarize && opts.identity === '-') throw new Error('Notarization needs a Developer ID identity');
  return { engine, out: path.resolve(positional[1]), ...opts };
}

/** The engine must be the universal, ai.integra.engine-signed build: anything else breaks the shared Keychain identity. */
function checkEngine(engine) {
  const exe = path.join(engine, 'integra-engine');
  if (!fs.existsSync(exe)) throw new Error('Pass the whole integra-engine directory');
  if (archs(exe) !== 'arm64 x86_64') throw new Error('The engine is not universal2; rebuild with ops/package_runtime.py');
  if (signingIdentifier(exe) !== 'ai.integra.engine') throw new Error('The engine is not signed as ai.integra.engine; rebuild with ops/package_runtime.py');
  return exe;
}

const { runtimeModules, pruneNative, verifyLinks, shipped } = require('./package-common');

/** One single-architecture app from an Electron.app of that architecture. */
function assemble(electronApp, destination, engine, modules, arch) {
  run('/usr/bin/ditto', [electronApp, destination]);
  const resources = path.join(destination, 'Contents/Resources');
  require('./assistant-resources').copyNativeResources(root,resources,'darwin',arch);
  fs.rmSync(path.join(resources, 'default_app.asar'), { force: true });
  const app = path.join(resources, 'app'); fs.mkdirSync(app);
  for (const name of ['src', 'assets', 'plugins', 'package.json']) fs.cpSync(path.join(root, name), path.join(app, name), { filter: shipped, recursive: true, verbatimSymlinks: true });
  // CodeMirror imports are served from node_modules by the import map.
  for (const name of modules) fs.cpSync(path.join(root, 'node_modules', name), path.join(app, 'node_modules', name), { recursive: true, verbatimSymlinks: true });
  pruneNative(path.join(app, 'node_modules'), arch);
  run('/usr/bin/ditto', [engine, path.join(resources, 'engine')]);
  // ripgrep, for the assistant's grep, with its licences beside it; only this Mac's half of it.
  run('/usr/bin/ditto', [path.join(root, 'vendor/ripgrep'), path.join(resources, 'ripgrep')]);
  fs.rmSync(path.join(resources, 'ripgrep/linux-x64'), { recursive: true, force: true });
  const rg = path.join(resources, 'ripgrep/rg');
  run('/usr/bin/lipo', [rg, '-thin', KINDS[arch].lipo, '-output', rg]);
  fs.renameSync(path.join(destination, 'Contents/MacOS/Electron'), path.join(destination, 'Contents/MacOS/Integra'));
  for (const [key, value] of Object.entries({ CFBundleExecutable: 'Integra', CFBundleName: 'Integra', CFBundleDisplayName: 'Integra',
    CFBundleIdentifier: 'com.integra.gui', CFBundleShortVersionString: pkg.version, CFBundleVersion: pkg.version })) {
    run('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, path.join(destination, 'Contents/Info.plist')]);
  }
  declarePlanDocument(path.join(destination, 'Contents/Info.plist'));
  declareUrlScheme(path.join(destination, 'Contents/Info.plist'));
  require('./callPermissions').declareCallPermissions(path.join(destination, 'Contents/Info.plist'));
  const icon = path.join(root, 'assets/brand/icon.icns');
  if (fs.existsSync(icon)) fs.copyFileSync(icon, path.join(resources, 'electron.icns'));
  // Chromium's own strings in ~55 languages (49 MB). Integra is English; a missing language falls
  // back to English, which is what electron-builder's `electronLanguages` relies on too.
  for (const folder of [resources, path.join(destination, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Resources')]) {
    for (const name of fs.readdirSync(folder)) {
      if (name.endsWith('.lproj') && !/^(en|Base)[._]/.test(name)) fs.rmSync(path.join(folder, name), { recursive: true });
    }
  }
}

/** Assemble, sign and check one architecture's app, then put it in a DMG. */
async function build({ arch, engine, out, identity, notarize, modules, work, compact }) {
  const kind = KINDS[arch].name;
  // In a `.noindex` folder: Spotlight skips it, so a build never shows up as another Integra in the app list.
  const app = path.join(out, `${kind}.noindex`, 'Integra.app'), dmg = path.join(out, `Integra-${pkg.version}-${kind}.dmg`);
  if (fs.existsSync(app) || fs.existsSync(dmg)) throw new Error('Output exists; choose a fresh directory');
  const version = require('electron/package.json').version;
  const { downloadArtifact } = require('@electron/get');
  const zip = await downloadArtifact({ version, artifactName: 'electron', platform: 'darwin', arch });
  run('/usr/bin/ditto', ['-x', '-k', zip, path.join(work, `electron-${arch}`)]);
  fs.mkdirSync(path.dirname(app), { recursive: true });
  assemble(path.join(work, `electron-${arch}/Electron.app`), app, engine, modules, arch);
  await require('./compact-model-resource').copyCompactResources(compact, path.join(app, 'Contents/Resources'));
  verifyLinks(app, app);
  await require('./harden-electron').hardenElectron(app);

  const entitlements = path.join(root, 'build', identity === '-' ? 'app-local.entitlements' : 'app.entitlements');
  const engineDir = path.join(app, 'Contents/Resources/engine') + path.sep;
  const { sign } = await import('@electron/osx-sign');
  await sign({ app, identity, identityValidation: identity !== '-', platform: 'darwin', hardenedRuntime: true,
    timestamp: identity === '-' ? 'none' : undefined, preAutoEntitlements: false,
    ignore: file => file.startsWith(engineDir) || file.startsWith(path.join(app,'Contents/Resources/claude')+path.sep),            // keep the engine's own signature
    optionsForFile: () => ({ hardenedRuntime: true, entitlements }) });

  // Everything the release depends on, checked on the artifact rather than assumed.
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  if (archs(path.join(app, 'Contents/MacOS/Integra')) !== KINDS[arch].lipo) throw new Error(`Integra.app is not ${KINDS[arch].lipo}`);
  run('/usr/bin/codesign', ['--verify', '--strict', path.join(app, 'Contents/Resources/ripgrep/rg')]);
  const identifier = signingIdentifier(path.join(engineDir, 'integra-engine'));
  if (identifier !== 'ai.integra.engine') throw new Error(`The bundled engine lost its identifier (${identifier})`);
  for (const model of ['nli/weights.npz', 'arctic-xs/weights.npz']) {
    if (!fs.existsSync(path.join(engineDir, 'models', model))) throw new Error(`The engine does not carry models/${model}`);
  }
  const granted = read('/usr/bin/codesign', ['-d', '--entitlements', '-', '--xml', path.join(app, 'Contents/MacOS/Integra')]);
  if (identity !== '-' && granted.includes('disable-library-validation')) throw new Error('A release app must not relax library validation');

  const stage = path.join(work, `dmg-${arch}`); fs.mkdirSync(stage);
  run('/usr/bin/ditto', [app, path.join(stage, 'Integra.app')]);
  fs.symlinkSync('/Applications', path.join(stage, 'Applications'));
  // LZMA (ULMO): about a fifth smaller than the zlib default, and readable on every macOS
  // Electron still supports (13+).
  run('/usr/bin/hdiutil', ['create', '-volname', 'Integra', '-srcfolder', stage, '-fs', 'HFS+', '-format', 'ULMO', '-quiet', dmg]);
  if (identity !== '-') run('/usr/bin/codesign', ['--sign', identity, '--timestamp', dmg]);
  if (notarize) {
    run('/usr/bin/xcrun', ['notarytool', 'submit', dmg, '--keychain-profile', notarize, '--wait']);
    run('/usr/bin/xcrun', ['stapler', 'staple', dmg]);
    run('/usr/sbin/spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '-vv', dmg]);
  }
  const mb = file => (fs.statSync(file).size / 1048576).toFixed(0);
  console.log(`Integra.app (${kind}, ${identity === '-' ? 'local signature' : 'signed'}): ${app}\nDisk image: ${dmg} (${mb(dmg)} MB)`);
}

async function main() {
  if (process.platform !== 'darwin') throw new Error('macOS packaging requires macOS');
  const { engine, out, identity, notarize, archs: wanted } = parse(process.argv.slice(2));
  checkEngine(engine);
  const rg = path.join(root, 'vendor/ripgrep/rg');
  if (!fs.existsSync(rg)) throw new Error('ripgrep is missing: npm run fetch-ripgrep');
  if (archs(rg) !== 'arm64 x86_64') throw new Error('vendor/ripgrep/rg is not universal; re-run npm run fetch-ripgrep');
  if (!fs.existsSync(path.join(root, 'vendor/ripgrep/LICENSE-MIT'))) throw new Error('ripgrep must ship with its licence');
  fs.mkdirSync(out, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-package-'));
  try {
    const modules = runtimeModules();
    const compact = await require('./compact-model-resource').compactResources(root, work);
    for (const arch of wanted) await build({ arch, engine, out, identity, notarize, modules, work, compact });
    // For installed copies' in-app updates (src/main/appUpdates.js): upload it with the DMGs.
    console.log(`Update info: ${require('./updateInfo').writeMacUpdateInfo(out, pkg.version)}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.message || error); process.exitCode = 1; });
