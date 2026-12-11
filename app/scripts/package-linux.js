#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { runtimeModules, pruneNative, verifyLinks, shipped } = require('./package-common');
const root = path.resolve(__dirname, '..');
const pkg = require('../package.json');
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...opts });

function elf(file, required = true) {
  const fd = fs.openSync(file, 'r'); const header = Buffer.alloc(20);
  try { fs.readSync(fd, header, 0, 20, 0); } finally { fs.closeSync(fd); }
  const isElf = header.subarray(0, 4).equals(Buffer.from([127, 69, 76, 70]));
  if ((!isElf && required) || (isElf && (header[4] !== 2 || header[5] !== 1 || header.readUInt16LE(18) !== 62)))
    throw new Error('Expected Linux x64 ELF: ' + file);
  return isElf;
}

function validateTree(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) validateTree(file);
    else if (entry.isFile()) elf(file, entry.name.endsWith('.node') || /\.so(?:\.|$)/.test(entry.name));
  }
}

function checkEngine(engine) {
  elf(path.join(engine, 'integra-engine'));
  const meta = JSON.parse(fs.readFileSync(path.join(engine, 'build-platform.json'), 'utf8'));
  if (meta.platform !== 'linux' || meta.arch !== 'x64' || meta.baseline !== 'Ubuntu 22.04')
    throw new Error('Build the Linux x64 engine on Ubuntu 22.04 with ops/package_runtime.py');
  for (const file of ['models/nli/weights.npz', 'models/nli/spm.model', 'models/arctic-xs/weights.npz',
    'models/arctic-xs/vocab.txt', 'THIRD_PARTY_NOTICES.md', 'versions.json', 'llama/linux-x64/llama-server'])
    if (!fs.existsSync(path.join(engine, file))) throw new Error('Engine resource is missing: ' + file);
  validateTree(engine);
}

function configuration(out, version) {
  return {
    appId: 'com.integra.gui', productName: 'Integra', electronVersion: version,
    asar: false, npmRebuild: false, publish: [require('../src/main/releaseFeed')], directories: { output: out },
    // Local build metadata. Release distributors may supply their own public project URL/contact.
    extraMetadata: { homepage: process.env.INTEGRA_HOMEPAGE || 'https://github.com/theblackinternationalist1917-ctrl/integra_project', desktopName: 'integra.desktop' },
    protocols: [{ name: 'Integra shared vault invitation', schemes: ['integra'] }],
    fileAssociations: [{ ext: 'integraplan', name: 'Integra plan', mimeType: 'application/x-integra-plan' }],
    linux: { executableName: 'integra', category: 'Office',
      icon: path.join(root, 'assets/brand/icon.iconset/icon_256x256.png'),
      maintainer: process.env.INTEGRA_MAINTAINER || 'Integra contributors',
      desktop: { entry: { StartupWMClass: 'Integra', MimeType: 'x-scheme-handler/integra;application/x-integra-plan;' } },
      artifactName: 'Integra-' + pkg.version + '-linux-x64.${ext}', executableArgs: [] },
    toolsets: { appimage: '1.0.3' }, appImage: { executableArgs: [], compression: 'zstd' },
    deb: { packageName: 'integra-gui', compression: 'gz', appArmorProfile: path.join(root, 'build/linux/apparmor-profile.tpl'),
      depends: ['libc6 (>= 2.35)', 'bubblewrap', 'libseccomp2', 'libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6',
        'xdg-utils', 'libatspi2.0-0', 'libuuid1', 'libsecret-1-0', 'libgbm1', 'libasound2'], recommends: [] },
  };
}

async function main(argv = process.argv.slice(2)) {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Package on Ubuntu 22.04 Linux x64');
  if (argv.length !== 2) throw new Error('Usage: npm run package:linux -- <engine-dir> <output-dir>');
  let engine = path.resolve(argv[0]); if (fs.statSync(engine).isFile()) engine = path.dirname(engine);
  const out = path.resolve(argv[1]); checkEngine(engine);
  fs.mkdirSync(out, { recursive: true });
  if (fs.readdirSync(out).length) throw new Error('Choose a fresh output directory');
  run(process.execPath, [path.join(root, 'scripts/fetch-ripgrep.js'), '--platform', 'linux']);
  const stage = path.join(out, '.linux-stage'); fs.mkdirSync(stage);
  try {
    const version = require('electron/package.json').version;
    const zip = await require('@electron/get').downloadArtifact({ version, artifactName: 'electron', platform: 'linux', arch: 'x64' });
    run('unzip', ['-q', zip, '-d', stage]);
    fs.renameSync(path.join(stage, 'electron'), path.join(stage, 'integra'));
    fs.rmSync(path.join(stage, 'resources/default_app.asar'));
    const app = path.join(stage, 'resources/app'); fs.mkdirSync(app);
    for (const name of ['src', 'assets', 'plugins', 'package.json']) fs.cpSync(path.join(root, name), path.join(app, name), { filter: shipped, recursive: true, verbatimSymlinks: true });
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ ...pkg, name: 'integra', desktopName: 'integra.desktop' }, null, 2) + '\n');
    for (const name of runtimeModules()) fs.cpSync(path.join(root, 'node_modules', name), path.join(app, 'node_modules', name), { recursive: true, verbatimSymlinks: true });
    pruneNative(path.join(app, 'node_modules'), 'x64', 'linux');
    fs.cpSync(engine, path.join(stage, 'resources/engine'), { recursive: true, verbatimSymlinks: true });
    require('./assistant-resources').copyNativeResources(root,path.join(stage,'resources'),'linux','x64');
    const compact = require('./compact-model-resource');
    const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-compact-model-'));
    try { await compact.copyCompactResources(await compact.compactResources(root, cache), path.join(stage, 'resources')); }
    finally { fs.rmSync(cache, { recursive: true, force: true }); }
    fs.cpSync(path.join(root, 'vendor/ripgrep/linux-x64'), path.join(stage, 'resources/ripgrep'), { recursive: true });
    elf(path.join(stage, 'resources/ripgrep/rg'));
    validateTree(stage); verifyLinks(stage, stage);
    await require('./harden-electron').hardenElectron(path.join(stage, 'integra'));
    const { build, Platform, Arch } = require('electron-builder');
    const artifacts = await require('./linux-builder').withLinuxBuilder(out, path.join(root, 'build/linux/AppRun'), () =>
      build({ projectDir: root, prepackaged: stage, publish: 'never',
        targets: Platform.LINUX.createTarget(['AppImage', 'deb'], Arch.x64), config: configuration(out, version) }));
    // Check the resulting AppImage, not just the source template.
    const image = artifacts.find(file => file.endsWith('.AppImage'));
    if (!image) throw new Error('The AppImage installer is required');
    const extract = path.join(out, '.verify'); fs.mkdirSync(extract);
    run(image, ['--appimage-extract', 'AppRun'], { cwd: extract, stdio: 'pipe' });
    const actual = fs.readFileSync(path.join(extract, 'squashfs-root/AppRun'));
    if (!actual.equals(fs.readFileSync(path.join(root, 'build/linux/AppRun')))) throw new Error('AppImage changed the secure launcher');
    fs.rmSync(extract, { recursive: true });
    fs.copyFileSync(path.join(root, 'scripts/integrate-appimage.sh'), path.join(out, 'integrate-appimage.sh'));
    const names = fs.readdirSync(out).filter(name => /\.(AppImage|deb)$/.test(name)).sort();
    const sums = [];
    for (const name of names) {
      const hash = crypto.createHash('sha256');
      for await (const chunk of fs.createReadStream(path.join(out, name))) hash.update(chunk);
      sums.push(hash.digest('hex') + '  ' + name);
    }
    fs.writeFileSync(path.join(out, 'SHA256SUMS'), sums.join('\n') + '\n');
    console.log('Linux installers and SHA256SUMS:', out);
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}
if (require.main === module) main().catch(error => { console.error(error.message || error); process.exitCode = 1; });
module.exports = { elf, validateTree, checkEngine, configuration };
