'use strict';
/*
 * In-app updates on the Mac, through the real electron-updater (src/main/appUpdates.js):
 *
 *   npm run smoke:updates
 *
 * A local release feed serves a latest-mac.yml (written by scripts/updateInfo.js, as packaging does)
 * and a DMG holding a locally signed Integra.app. electron-updater checks the feed and downloads the
 * DMG with its sha512; the app is staged where updates.js swaps it in. Then the same release with a
 * DMG that does not match its sha512 is refused, and nothing is staged. Nothing is installed.
 *
 * The release is 999.0.0: run as a script, Electron reports its own version as the app's.
 */
const { app } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { Updates } = require('../src/main/updates');
const { AppUpdates } = require('../src/main/appUpdates');
const { writeMacUpdateInfo } = require('./updateInfo');

const VERSION = '999.0.0';
const KIND = process.arch === 'arm64' ? 'apple-silicon' : 'intel';

function release(dir) {
  const bundle = path.join(dir, 'src/Integra.app'), contents = path.join(bundle, 'Contents');
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
  // Electron's own launcher: a real executable of this Mac's processor, as Integra's is.
  fs.copyFileSync(path.join(path.dirname(process.execPath), 'Electron'), path.join(contents, 'MacOS/Integra'));
  fs.writeFileSync(path.join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.integra.gui</string><key>CFBundleExecutable</key><string>Integra</string>
<key>CFBundleShortVersionString</key><string>${VERSION}</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`);
  execFileSync('/usr/bin/codesign', ['--sign', '-', '--force', bundle], { stdio: 'ignore' });
  const feed = path.join(dir, 'feed'); fs.mkdirSync(feed);
  execFileSync('/usr/bin/hdiutil', ['create', '-volname', 'Integra', '-srcfolder', path.dirname(bundle), '-format', 'UDZO', '-quiet',
    path.join(feed, `Integra-${VERSION}-${KIND}.dmg`)]);
  writeMacUpdateInfo(feed, VERSION);
  return feed;
}

function serve(root) {
  const server = http.createServer((req, res) => {
    const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Length': fs.statSync(file).size });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-update-smoke-'));
  fs.mkdirSync(path.join(dir, 'profile'));
  app.setPath('userData', path.join(dir, 'profile'));
  const feed = release(dir);
  const server = await serve(feed);
  const url = `http://127.0.0.1:${server.address().port}/`;
  const updates = new Updates({ app, resources: process.resourcesPath, root: path.resolve(__dirname, '..') });
  const appUpdates = new AppUpdates({ app, updates, busy: () => false, env: { INTEGRA_UPDATE_FEED: url } });
  const fail = message => { throw new Error(message); };
  try {
    const found = await appUpdates.check();
    if (!found.available || found.version !== VERSION) fail(`the check did not find ${VERSION}: ${JSON.stringify(found)}`);
    const done = await appUpdates.download();
    if (done.state !== 'ready' || !updates.status().staged) fail(`not staged: ${JSON.stringify(done)}`);
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', path.join(updates.dir, 'staged/Integra.app')]);
    console.log(`staged ${VERSION} from ${url} (electron-updater ${require('electron-updater/package.json').version})`);

    // The same release, but the DMG on the server is not the one its latest-mac.yml describes.
    fs.rmSync(path.join(updates.dir, 'staged'), { recursive: true });
    fs.appendFileSync(path.join(feed, `Integra-${VERSION}-${KIND}.dmg`), 'x');
    const refused = await appUpdates.download();
    if (refused.state !== 'failed' || updates.status().staged) fail(`a mismatched DMG was not refused: ${JSON.stringify(refused)}`);
    console.log(`refused a DMG that does not match its sha512: ${refused.error}`);
    console.log('PASS');
  } finally {
    server.close();
    // Chromium may still be writing its profile here; a leftover temp folder is harmless.
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* the OS clears it */ }
  }
}

app.whenReady().then(main).then(() => app.exit(0), error => { console.error('FAIL', error.message); app.exit(1); });
