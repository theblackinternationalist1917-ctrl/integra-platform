const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const { AppUpdates, RELEASES, installMode, notesOf, macFile, whenQuiet } = require('../src/main/appUpdates');
const { macUpdateInfo } = require('../scripts/updateInfo');

const digest = file => crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64');
const tick = () => new Promise(resolve => setTimeout(resolve, 15));

/** electron-updater's autoUpdater as far as appUpdates.js uses it, with a release to offer. */
function fakeUpdater(info, { fail = null } = {}) {
  return {
    calls: [], setFeedURL(feed) { this.feed = feed; }, on() {},
    async checkForUpdates() {
      if (fail) throw new Error(fail);
      return { isUpdateAvailable: Boolean(info), updateInfo: info };
    },
    async downloadUpdate() { this.calls.push('download'); },
    quitAndInstall(...args) { this.calls.push(['quitAndInstall', ...args]); },
    httpExecutor: { async download(url, dest, options) { this.url = url; this.options = options; fs.copyFileSync(info.source, dest); } },
  };
}

/** releaseApi.js's reader, as appUpdates.js uses it: the private feed's release, read with a token. */
function fakeApi({ info = null, fail = null, bytes = null } = {}) {
  return {
    calls: [],
    async updateInfo(token, platform) {
      this.calls.push(['updateInfo', token, platform]);
      if (fail) throw new Error(fail);
      return info || { version: '0.1.9', files: [], assets: [] };
    },
    async bytes(token, assetId, dest) {
      this.calls.push(['bytes', token, assetId]);
      if (bytes) return bytes(dest);
      fs.writeFileSync(dest, 'downloaded');
      return dest;
    },
  };
}

function setup({ platform = 'darwin', info = null, busy = () => false, explain = null, fail = null, run,
  bundle = null, api = null, token = () => 'gh-token', packaged = true, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-app-updates-'));
  const updates = { dir, restarted: 0, status: () => ({ staged: fs.existsSync(path.join(dir, 'staged/Integra.app')) }),
    bundle: () => bundle, restart() { this.restarted++; } };
  const updater = fakeUpdater(info, { fail });
  const app = { isPackaged: packaged, getVersion: () => '0.1.9' };
  const changes = [];
  const reader = api || fakeApi({ info, fail });
  const au = new AppUpdates({ app, updates, busy, explain, platform, arch: 'arm64', env, updater, run, token,
    releaseApi: () => reader, quietEvery: 5, onChange: s => changes.push(s) });
  return { au, updater, updates, dir, changes, api: reader };
}

test('each kind of install updates its own way', () => {
  assert.equal(installMode('darwin'), 'stage');
  assert.equal(installMode('win32'), 'install');
  assert.equal(installMode('linux', { APPIMAGE: '/home/a/Integra.AppImage' }), 'install');
  assert.equal(installMode('linux', {}), 'notice');   // .deb and Flatpak: the system's updater
});

test("GitHub's HTML release notes are shown as text", () => {
  const info = { releaseNotes: '<h2>Fixes</h2><ul><li>Search &amp; replace</li><li>Faster sync</li></ul>' };
  assert.equal(notesOf(info), 'Fixes\n- Search & replace\n- Faster sync');
  assert.equal(notesOf({ releaseNotes: [{ version: '1', note: '<p>One</p>' }, { version: '2', note: 'Two' }] }), 'One\n\nTwo');
});

test("the Mac installer for this processor is found in latest-mac.yml, from the release's own URL", () => {
  const info = { version: '0.2.0', files: [{ url: 'Integra-0.2.0-intel.dmg', sha512: 'x' }, { url: 'Integra-0.2.0-apple-silicon.dmg', sha512: 'y' }] };
  assert.equal(macFile(info, 'arm64', RELEASES).url.href,
    `https://github.com/${RELEASES.owner}/${RELEASES.repo}/releases/download/v0.2.0/Integra-0.2.0-apple-silicon.dmg`);
  assert.equal(macFile(info, 'x64', { provider: 'generic', url: 'http://127.0.0.1:9/feed' }).url.href, 'http://127.0.0.1:9/feed/Integra-0.2.0-intel.dmg');
  assert.throws(() => macFile({ version: '0.2.0', files: [info.files[0]] }, 'arm64', RELEASES), /Apple silicon/);
});

test('latest-mac.yml lists every DMG of the version with its sha512 and size', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-update-info-'));
  for (const kind of ['apple-silicon', 'intel']) fs.writeFileSync(path.join(dir, `Integra-0.2.0-${kind}.dmg`), kind);
  fs.writeFileSync(path.join(dir, 'Integra-0.1.9-intel.dmg'), 'old');
  const info = macUpdateInfo(dir, '0.2.0', new Date('2026-10-18T00:00:00Z'));
  assert.deepEqual(info.files.map(f => [f.url, f.size]), [['Integra-0.2.0-apple-silicon.dmg', 13], ['Integra-0.2.0-intel.dmg', 5]]);
  assert.equal(info.files[1].sha512, digest(path.join(dir, 'Integra-0.2.0-intel.dmg')));
  assert.equal(info.releaseDate, '2026-10-18T00:00:00.000Z');
});

test('nothing installs while an assistant turn is running; it goes in once the turn ends', async () => {
  let running = true, done = 0;
  const waited = [];
  const finished = whenQuiet(() => running, () => ++done, { every: 5, onWait: () => waited.push(true) });
  await tick();
  assert.equal(done, 0); assert.deepEqual(waited, [true]);
  running = false;
  assert.equal(await finished, 1);
  assert.equal(await whenQuiet(() => false, () => 'now'), 'now');
});

test('the release is private, so a check reads it through the API with the saved token', async () => {
  const asked = [];
  const info = { version: '0.2.0', releaseNotes: '<p>Faster sync</p>', files: [], assets: [{ id: 7, name: 'latest-mac.yml' }],
    page: 'https://github.com/o/r/releases/tag/v0.2.0' };
  const { au, api, updater } = setup({ info,
    explain: async request => { asked.push(request); return { text: '- Sync is faster', by: 'Apple Intelligence' }; } });
  assert.equal(au.status().private, true);
  const result = await au.check();
  assert.equal(result.available, true);
  assert.equal(result.version, '0.2.0');
  assert.equal(result.notes, 'Faster sync');
  assert.equal(result.page, 'https://github.com/o/r/releases/tag/v0.2.0');
  assert.deepEqual(api.calls, [['updateInfo', 'gh-token', 'darwin']]);
  // electron-updater is never pointed at a private repository: its provider reads public web pages.
  assert.equal(updater.feed, undefined);
  await tick();
  assert.deepEqual(asked, [{ notes: 'Faster sync', version: '0.2.0', modelPath: null }]);
  assert.deepEqual(au.status().summary, { text: '- Sync is faster', by: 'Apple Intelligence' });
  assert.equal(au.status().state, 'available');     // the summary changed nothing else
});

test('with no saved token the check fails with the thing to do about it', async () => {
  const { au } = setup({ token: () => null, api: fakeApi({ fail: 'Integra’s releases are private, so checking for a new version needs a GitHub token.' }) });
  const result = await au.check();
  assert.equal(result.state, 'failed');
  assert.match(result.error, /private/);
});

test('a release that is not newer reads as up to date', async () => {
  const { au } = setup({ api: fakeApi({ info: { version: '0.1.9', files: [], assets: [] } }) });
  const result = await au.check();
  assert.equal(result.state, 'current'); assert.equal(result.available, false);
});

test('with no model, or a failing one, the notes stand alone', async () => {
  const { au } = setup({ info: { version: '0.2.0', releaseNotes: 'Fixes', files: [], assets: [] }, explain: async () => { throw new Error('no engine'); } });
  await au.check(); await tick();
  assert.equal(au.status().summary, null);
  assert.equal(au.status().notes, 'Fixes');
});

test('an unreachable feed is a state rather than an error', async () => {
  const failed = await setup({ fail: 'net::ERR_INTERNET_DISCONNECTED' }).au.check();
  assert.equal(failed.state, 'failed'); assert.match(failed.error, /ERR_INTERNET_DISCONNECTED/);
});

test('a public feed still goes through electron-updater, as a local server does', async () => {
  const { au, updater } = setup({ packaged: false, env: { INTEGRA_UPDATE_FEED: 'http://127.0.0.1:9/feed' },
    info: { version: '0.2.0', releaseNotes: 'Fixes', files: [] } });
  assert.equal(au.status().private, false);
  const result = await au.check();
  assert.equal(result.available, true);
  assert.equal(updater.feed.provider, 'generic');
  assert.equal(result.page, null);          // a generic feed has no release page to open
});

test('the switch is off until turned on, and is remembered', () => {
  const { au, dir } = setup();
  assert.equal(au.status().automatic, false);
  au.setAutomatic(true); au.stop();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'releases.json'), 'utf8')), { automatic: true });
  assert.equal(au.status().automatic, true);
});

test('Windows and Linux cannot install from a private feed, so they point at the release page', async () => {
  const page = 'https://github.com/o/r/releases/tag/v0.2.0';
  const info = { version: '0.2.0', releaseNotes: 'Fixes', files: [], assets: [], page };
  for (const platform of ['win32', 'linux']) {
    const { au } = setup({ platform, env: { APPIMAGE: '/home/a/Integra.AppImage' }, info });
    const result = await au.check();
    assert.equal(result.state, 'available');
    assert.equal(result.mode, 'notice');
    assert.equal(result.page, page);
    await assert.rejects(() => au.download(), /open the release page/);
  }
});

test('a public feed on Windows still has electron-updater download and wait for a quiet moment', async () => {
  let running = true;
  const { au, updater } = setup({ platform: 'win32', packaged: false, env: { INTEGRA_UPDATE_FEED: 'http://127.0.0.1:9/feed' },
    info: { version: '0.2.0', releaseNotes: '', files: [] }, busy: () => running });
  await au.check();
  await au.download();
  assert.deepEqual(updater.calls, ['download']);
  assert.equal(au.status().state, 'ready');
  au.install();
  await tick();
  assert.equal(au.status().state, 'waiting');
  assert.equal(updater.calls.length, 1);
  running = false;
  await tick();
  assert.deepEqual(updater.calls[1], ['quitAndInstall', false, true]);
});

test('a Mac download that does not match the release is refused and nothing is staged', async () => {
  const info = { version: '0.2.0', releaseNotes: '', files: [{ url: 'Integra-0.2.0-apple-silicon.dmg', sha512: 'not-it', size: 8 }],
    assets: [{ id: 11, name: 'Integra-0.2.0-apple-silicon.dmg' }] };
  const ran = [];
  const { au, api, updates } = setup({ info, run: (...a) => { ran.push(a); return ''; } });
  await au.check();
  await au.download();
  assert.deepEqual(api.calls[1], ['bytes', 'gh-token', 11]);        // the token fetched the asset itself
  assert.equal(au.status().state, 'failed'); assert.match(au.status().error, /does not match the release/);
  assert.deepEqual(ran, []);                                        // never even opened
  assert.equal(updates.status().staged, false);
  assert.throws(() => au.install(), /No update is ready/);
});

test('a staged Mac update installs through the existing swap, after the assistant turn', async () => {
  let running = true;
  const { au, updates, dir } = setup({ busy: () => running });
  fs.mkdirSync(path.join(dir, 'staged/Integra.app'), { recursive: true });
  assert.equal(au.status().staged, true);
  au.install();
  await tick();
  assert.equal(updates.restarted, 0);
  running = false;
  await tick();
  assert.equal(updates.restarted, 1);
});

const macOnly = { skip: process.platform !== 'darwin' && 'needs hdiutil and codesign' };

/** A locally signed Integra.app of `version` in a DMG, as package-app.js makes one. */
function makeDmg(dir, { version = '0.2.0', id = 'com.integra.gui', tamper = false } = {}) {
  const app = path.join(dir, 'src', 'Integra.app'), contents = path.join(app, 'Contents');
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
  fs.writeFileSync(path.join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleExecutable</key><string>Integra</string>
<key>CFBundleShortVersionString</key><string>${version}</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`);
  fs.writeFileSync(path.join(contents, 'MacOS/Integra'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  execFileSync('/usr/bin/codesign', ['--sign', '-', '--force', app], { stdio: 'ignore' });
  if (tamper) fs.appendFileSync(path.join(contents, 'Info.plist'), '\n');
  const dmg = path.join(dir, 'Integra.dmg');
  execFileSync('/usr/bin/hdiutil', ['create', '-volname', 'Integra', '-srcfolder', path.dirname(app), '-format', 'UDZO', '-quiet', dmg]);
  return dmg;
}

// lipo is the one stand-in: the test's executable is a script, where Integra's is Electron's binary.
const realTools = (cmd, args) => cmd === '/usr/bin/lipo' ? 'arm64'
  : execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

test('a Mac update is staged only if it is this app, the version announced, signature intact', macOnly, () => {
  const good = makeDmg(fs.mkdtempSync(path.join(os.tmpdir(), 'integra-dmg-')));
  const { au, dir } = setup({ run: realTools });
  assert.throws(() => au.stageFrom(good, '0.3.0'), /not version 0\.3\.0/);
  assert.equal(fs.existsSync(path.join(dir, 'staged/Integra.app')), false);
  // Compared with the running app's own identifier.
  const running = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-running-'));
  fs.mkdirSync(path.join(running, 'Contents'));
  fs.copyFileSync(path.join(path.dirname(good), 'src/Integra.app/Contents/Info.plist'), path.join(running, 'Contents/Info.plist'));
  execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleIdentifier', '-string', 'com.example.other', path.join(running, 'Contents/Info.plist')]);
  assert.throws(() => setup({ run: realTools, bundle: running }).au.stageFrom(good, '0.2.0'), /not Integra/);
  const tampered = makeDmg(fs.mkdtempSync(path.join(os.tmpdir(), 'integra-dmg-')), { tamper: true });
  assert.throws(() => au.stageFrom(tampered, '0.2.0'), /codesign/);
  assert.equal(fs.existsSync(path.join(dir, 'staged/Integra.app')), false);
  const staged = au.stageFrom(good, '0.2.0');
  assert.equal(staged, path.join(dir, 'staged/Integra.app'));
  assert.ok(fs.existsSync(path.join(staged, 'Contents/MacOS/Integra')));
  assert.deepEqual(fs.readdirSync(dir).filter(name => name.startsWith('mount-') || name === 'incoming.noindex'), []);   // nothing left mounted
});

test('a private Mac release stages from the DMG the token fetched', macOnly, async () => {
  const source = makeDmg(fs.mkdtempSync(path.join(os.tmpdir(), 'integra-dmg-')));
  const name = 'Integra-0.2.0-apple-silicon.dmg';
  const info = { version: '0.2.0', releaseNotes: '', files: [{ url: name, sha512: digest(source) }], assets: [{ id: 21, name }] };
  const { au, api } = setup({ info, run: realTools,
    api: fakeApi({ info, bytes: dest => { fs.copyFileSync(source, dest); return dest; } }) });
  await au.check();
  await au.download();
  assert.deepEqual(api.calls[1], ['bytes', 'gh-token', 21]);
  assert.equal(au.status().state, 'ready');
  assert.ok(fs.existsSync(path.join(au.updates.dir, 'staged/Integra.app/Contents/MacOS/Integra')));
});
