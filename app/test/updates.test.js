const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Updates, engineLibraries, electronSupported } = require('../src/main/updates');
const { compareVersions, repinRipgrep } = require('../scripts/upgrade');

test('an Electron version gets fixes while it is one of the newest three majors', () => {
  assert.equal(electronSupported('44.4.5', '44.5.0'), true);
  assert.equal(electronSupported('42.1.0', '44.5.0'), true);
  assert.equal(electronSupported('41.9.9', '44.5.0'), false);
  assert.equal(electronSupported('33.4.11', '44.5.0'), false);
});

test("the engine's libraries come from the versions.json its build writes", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-versions-'));
  const file = path.join(dir, 'versions.json');
  fs.writeFileSync(file, JSON.stringify({ numpy: '2.5.3', sentencepiece: '0.2.2', 'typesafe-sdk': '0.7.1', pydantic: '2.13.5' }));
  assert.deepEqual(engineLibraries(file), { numpy: '2.5.3', sentencepiece: '0.2.2', 'typesafe-sdk': '0.7.1' });
  assert.deepEqual(engineLibraries(path.join(dir, 'missing.json')), {});
});

test('versions compare by number, not by text', () => {
  assert.equal(compareVersions('15.10.0', '15.9.1'), 1);
  assert.equal(compareVersions('15.2.0', '15.2.0'), 0);
  assert.equal(compareVersions('14.1', '15.0.0'), -1);
});

test('a new ripgrep is pinned in fetch-ripgrep.js, and a changed file is refused', () => {
  const source = fs.readFileSync(path.join(__dirname, '../scripts/fetch-ripgrep.js'), 'utf8');
  const pins = { 'aarch64-apple-darwin': 'a'.repeat(64), 'x86_64-apple-darwin': 'b'.repeat(64) };
  const out = repinRipgrep(source, '16.0.0', pins);
  assert.match(out, /const VERSION = '16\.0\.0';/);
  assert.ok(out.includes(`'aarch64-apple-darwin': '${'a'.repeat(64)}'`) && out.includes(`'x86_64-apple-darwin': '${'b'.repeat(64)}'`));
  assert.throws(() => repinRipgrep('const nothing = 1;', '16.0.0', pins), /expected VERSION/);
});

test('without source folders, Upgrade is not offered and refuses to run', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-updates-'));
  const app = { getPath: name => (name === 'userData' ? home : '/Applications/Integra.app/Contents/MacOS/Integra'), isPackaged: true };
  const updates = new Updates({ app, resources: path.join(home, 'Resources'), root: home });
  const status = updates.status();
  assert.equal(status.canUpgrade, false);
  assert.equal(status.staged, false);
  assert.equal(status.versions.electron, process.versions.electron);
  await assert.rejects(updates.upgrade(() => {}), /source folders/);
});

test('with both source folders, Upgrade is offered in a packaged app', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-updates-'));
  const gui = path.join(home, 'gui'), harness = path.join(home, 'harness');
  fs.mkdirSync(path.join(gui, 'scripts'), { recursive: true }); fs.writeFileSync(path.join(gui, 'scripts/upgrade.js'), '');
  fs.mkdirSync(path.join(harness, 'ops'), { recursive: true }); fs.writeFileSync(path.join(harness, 'ops/package_runtime.py'), '');
  fs.writeFileSync(path.join(home, 'source.json'), JSON.stringify({ gui, harness }));
  const app = { getPath: name => (name === 'userData' ? home : '/Applications/Integra.app/Contents/MacOS/Integra'), isPackaged: true };
  assert.equal(new Updates({ app, resources: home, root: home, platform: 'darwin' }).status().canUpgrade, true);
  assert.equal(new Updates({ app, resources: home, root: home, platform: 'linux' }).status().canUpgrade, false);
  assert.equal(new Updates({ app: { ...app, isPackaged: false }, resources: home, root: home }).status().canUpgrade, false);
});

test('the restart swap waits for the old app to quit, then installs the new one and keeps the old', { skip: process.platform === 'win32' && 'the source-upgrade swap is macOS-only; Windows updates are new installers' }, async () => {
  const { spawn } = require('node:child_process');
  const { swapScript } = require('../src/main/updates');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-swap-'));
  const APP = path.join(dir, 'Applications/Integra.app'), FROM = path.join(dir, 'staged/Integra.app'), KEEP = path.join(dir, 'previous/Integra.app');
  for (const [folder, text] of [[APP, 'old'], [FROM, 'new'], [KEEP, 'older']]) { fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, 'v'), text); }
  // Stands in for Integra, still open. Waited on asynchronously: a blocked event loop would never
  // reap it, and a zombie still answers `kill -0` (the real app is reaped by launchd).
  const running = spawn('/bin/sleep', ['0.6']);
  const started = Date.now();
  const code = await new Promise(resolve => spawn('/bin/sh', ['-c', swapScript(running.pid, 'true')], { env: { APP, FROM, KEEP } }).on('close', resolve));
  assert.equal(code, 0);
  assert.ok(Date.now() - started >= 400, 'swapped before the old app had quit');
  assert.equal(fs.readFileSync(path.join(APP, 'v'), 'utf8'), 'new');
  assert.equal(fs.readFileSync(path.join(KEEP, 'v'), 'utf8'), 'old');
  assert.ok(!fs.existsSync(FROM));
});

test('update checks bound response bodies, refuse redirects and use deadlines', async t => {
  const original = global.fetch; const requests = [];
  global.fetch = async (url, options) => {
    requests.push(options);
    return new Response('oversize fixture', { headers: { 'content-length': String(8 * 1024 * 1024 + 1) } });
  };
  t.after(() => { global.fetch = original; });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-update-check-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const updates = new Updates({ app: { getPath: () => home, isPackaged: false }, resources: home, root: home });
  const result = await updates.check();
  assert.equal(result.electronSupported, null);
  assert.equal(requests.length, 6);
  assert.ok(requests.every(o => o.redirect === 'error' && o.signal instanceof AbortSignal));
});

test('an installer move failure restores the current app and preserves the previous restore point', { skip: process.platform === 'win32' && 'the source-upgrade swap is macOS-only; Windows updates are new installers' }, t => {
  const { spawnSync } = require('node:child_process'), { swapScript } = require('../src/main/updates');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-swap-failed-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const APP = path.join(dir, 'Integra.app'), FROM = path.join(dir, 'missing.app'), KEEP = path.join(dir, 'previous.app');
  for (const [p, text] of [[APP, 'current'], [KEEP, 'previous']]) { fs.mkdirSync(p); fs.writeFileSync(path.join(p, 'v'), text); }
  const result = spawnSync('/bin/sh', ['-c', swapScript(99999999, 'true')], { env: { APP, FROM, KEEP } });
  assert.equal(result.status, 1); assert.equal(fs.readFileSync(path.join(APP, 'v'), 'utf8'), 'current');
  assert.equal(fs.readFileSync(path.join(KEEP, 'v'), 'utf8'), 'previous');
  assert.equal(fs.existsSync(KEEP + '.tmp'), false);
});

test('restoring swaps the previous app directly, preserving both versions for another restore', { skip: process.platform === 'win32' && 'the source-upgrade swap is macOS-only; Windows updates are new installers' }, t => {
  const { spawnSync } = require('node:child_process'), { swapScript } = require('../src/main/updates');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-restore-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const APP = path.join(dir, 'Integra.app'), KEEP = path.join(dir, 'previous.app');
  for (const [p, text] of [[APP, 'new'], [KEEP, 'old']]) { fs.mkdirSync(p); fs.writeFileSync(path.join(p, 'v'), text); }
  for (const expected of ['old', 'new']) {
    assert.equal(spawnSync('/bin/sh', ['-c', swapScript(99999999, 'true')], { env: { APP, FROM: KEEP, KEEP } }).status, 0);
    assert.equal(fs.readFileSync(path.join(APP, 'v'), 'utf8'), expected);
  }
});
