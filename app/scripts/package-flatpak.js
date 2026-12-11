#!/usr/bin/env node
'use strict';
// Repackage the verified Linux installer with Electron's Flatpak BaseApp and Zypak.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { checkEngine, validateTree } = require('./package-linux');
const root = path.resolve(__dirname, '..');
const id = 'com.integra.gui';
const run = (command, args, options = {}) => execFileSync(command, args, { stdio: 'inherit', ...options });
function manifest() {
  return {
    'app-id': id, runtime: 'org.freedesktop.Platform', 'runtime-version': '25.08',
    sdk: 'org.freedesktop.Sdk', base: 'org.electronjs.Electron2.BaseApp', 'base-version': '25.08',
    command: 'integra', 'separate-locales': false,
    'finish-args': ['--share=ipc', '--share=network', '--socket=wayland', '--socket=fallback-x11',
      '--socket=pulseaudio', '--device=dri', '--filesystem=home', '--filesystem=/media',
      '--filesystem=/mnt', '--filesystem=/run/media', '--talk-name=org.freedesktop.secrets',
      '--env=ELECTRON_TRASH=gio', '--env=XCURSOR_PATH=/run/host/user-share/icons:/run/host/share/icons'],
    modules: [{ name: 'integra', buildsystem: 'simple', 'build-commands': [
      'mkdir -p /app/integra && cp -a payload/. /app/integra/',
      'install -Dm755 integra /app/bin/integra',
      `install -Dm644 ${id}.desktop /app/share/applications/${id}.desktop`,
      `install -Dm644 ${id}.metainfo.xml /app/share/metainfo/${id}.metainfo.xml`,
      `install -Dm644 ${id}.xml /app/share/mime/packages/${id}.xml`,
      `install -Dm644 icon.png /app/share/icons/hicolor/256x256/apps/${id}.png`,
    ], sources: [{ type: 'dir', path: 'payload', dest: 'payload' },
      ...['integra', `${id}.desktop`, `${id}.metainfo.xml`, `${id}.xml`, 'icon.png'].map(file => ({ type: 'file', path: file }))] }],
  };
}
async function main(args = process.argv.slice(2)) {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Build Flatpak on Linux x64');
  if (args.length !== 2) throw new Error('Usage: npm run package:flatpak -- <verified.deb> <fresh-output-dir>');
  const deb = path.resolve(args[0]), out = path.resolve(args[1]);
  fs.mkdirSync(out, { recursive: true });
  if (fs.readdirSync(out).length) throw new Error('Choose a fresh output directory');
  const work = path.join(out, '.flatpak-work'); fs.mkdirSync(work);
  try {
    run('dpkg-deb', ['-x', deb, path.join(work, 'deb')]);
    const payload = path.join(work, 'payload');
    fs.renameSync(path.join(work, 'deb/opt/Integra'), payload);
    fs.rmSync(path.join(work, 'deb'), { recursive: true });
    checkEngine(path.join(payload, 'resources/engine')); validateTree(payload);
    const { bundledCompactModel } = require('../src/main/compactModel');
    await require('./compact-model-resource').verifyCompactModel(bundledCompactModel(path.join(payload, 'resources')));
    const pkgFile = path.join(payload, 'resources/app/package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgFile));
    pkg.desktopName = `${id}.desktop`;
    fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2)+'\n');
    for (const name of ['integra', `${id}.desktop`, `${id}.metainfo.xml`, `${id}.xml`])
      fs.copyFileSync(path.join(root, 'build/flatpak', name), path.join(work, name));
    fs.copyFileSync(path.join(root, 'assets/brand/icon.iconset/icon_256x256.png'), path.join(work, 'icon.png'));
    const metadata = path.join(work, `${id}.metainfo.xml`);
    fs.writeFileSync(metadata, fs.readFileSync(metadata, 'utf8').replace('@VERSION@', pkg.version));
    const spec = path.join(work, `${id}.json`);
    fs.writeFileSync(spec, JSON.stringify(manifest(), null, 2)+'\n');
    run('desktop-file-validate', [path.join(work, `${id}.desktop`)]);
    run('appstream-util', ['validate-relax', '--nonet', metadata]);
    // Dependencies must already be installed; do not silently change a user's remotes.
    const repo = path.join(out, 'repo');
    run('flatpak-builder', ['--user', '--disable-rofiles-fuse', '--force-clean', '--repo='+repo, path.join(work, 'build'), spec]);
    const bundle = path.join(out, `Integra-${pkg.version}-linux-x64.flatpak`);
    run('flatpak', ['build-bundle', '--runtime-repo=https://flathub.org/repo/flathub.flatpakrepo', repo, bundle, id]);
    const digest = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(bundle)) digest.update(chunk);
    fs.writeFileSync(path.join(out, 'SHA256SUMS'), digest.digest('hex')+'  '+path.basename(bundle)+'\n');
    fs.copyFileSync(spec, path.join(out, `${id}.json`));
    console.log('Flatpak bundle and local update repository:', out);
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}
if (require.main === module) main().catch(error => { console.error(error.message || error); process.exitCode = 1; });
module.exports = { manifest };
