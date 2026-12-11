'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { KeyService } = require('../src/main/sealed/keyService');
const { registerLauncherConvert } = require('../src/main/launcherConvert');

const KDF = { opslimit: 1, memlimit: 8 * 1024 * 1024 };
const keychain = () => { const items = new Map(); let n = 0; return { encrypt: async v => { const id = `kc${n++}`; items.set(id, v); return id; }, decrypt: async id => items.get(id) }; };

async function rig(t, { shared = [] } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lconv-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const service = await KeyService.create({ dir, protection: keychain(), kdf: KDF });
  const handlers = new Map(); const offered = new Set(); const forced = new Set(); const sent = []; const trashed = []; let state = {};
  const win = { isDestroyed: () => false, webContents: { send: (c, u) => sent.push([c, u]) } };
  registerLauncherConvert({
    handle: (c, fn) => handlers.set(c, fn), pending: Promise.resolve(service), offered, getLauncher: () => win,
    collab: { service: { registry: { read: async () => ({ vaults: Object.fromEntries(shared.map((root, i) => [i, { root }])) }) } } },
    loadState: async () => state, saveState: async (s) => { state = s; }, forced, trash: async (p) => { trashed.push(p); },
  });
  const call = (c, ...a) => handlers.get(c)(...a);
  const folder = path.join(dir, 'Notes');
  await fs.mkdir(path.join(folder, 'sub'), { recursive: true });
  await fs.writeFile(path.join(folder, 'A.md'), 'alpha');
  await fs.writeFile(path.join(folder, 'sub', 'B.md'), 'beta');
  offered.add(folder);
  return { dir, service, call, folder, offered, forced, sent, trashed, state: () => state, setState: (s) => { state = s; } };
}

test('before the keys are set up, or for a folder that was not offered, Open just opens', async t => {
  const r = await rig(t);
  assert.deepEqual(await r.call('launcher:encryptCheck', r.folder), { action: 'open' });
  await r.service.setup();
  assert.deepEqual(await r.call('launcher:encryptCheck', path.join(r.dir, 'elsewhere')), { action: 'open' });
});

test('a plain folder is offered encryption with its counts, converted with progress, and its originals are trashed only when asked', async t => {
  const r = await rig(t);
  await r.service.setup();
  const check = await r.call('launcher:encryptCheck', r.folder);
  assert.deepEqual([check.action, check.name, check.files, check.bytes], ['encrypt', 'Notes', 2, 9]);
  const out = await r.call('launcher:encrypt', r.folder);
  assert.deepEqual([out.status, out.converted], ['done', 2]);
  assert.ok(r.sent.some(([c, u]) => c === 'launcher:encryptProgress' && u.total === 2));
  assert.equal(await r.service.isSealed(r.folder), true);
  assert.equal((await r.call('launcher:encryptCheck', r.folder)).action, 'open');   // now sealed
  assert.equal(r.trashed.length, 0);
  assert.deepEqual(await r.call('launcher:originals', r.folder, 'keep'), { ok: true, trashed: false });
  assert.deepEqual(r.state().keptOriginals, [r.folder]);
  assert.equal(r.trashed.length, 0);
  assert.deepEqual(await r.call('launcher:originals', r.folder, 'trash'), { ok: true, trashed: true });
  assert.match(r.trashed[0], /unencrypted originals/);
  assert.equal(r.state().keptOriginals.length, 0);
  assert.ok((await r.call('launcher:originals', r.folder, 'delete')).error);
});

test('a shared vault folder is never offered encryption (it stays plain until sealed serving lands)', async t => {
  const r = await rig(t);
  await r.service.setup();
  assert.equal((await r.call('launcher:encryptCheck', r.folder)).action, 'encrypt');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lconv2-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'Team');
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, 'x.md'), 'x');
  const handlers = new Map();
  registerLauncherConvert({
    handle: (c, fn) => handlers.set(c, fn), pending: Promise.resolve(r.service), offered: new Set([folder]), getLauncher: () => null,
    collab: { service: { registry: { read: async () => ({ vaults: { a: { root: folder } } }) } } }, loadState: async () => ({}), saveState: async () => {},
  });
  assert.deepEqual(await handlers.get('launcher:encryptCheck')(folder), { action: 'open' });
});

test('pausing stops between files and a second run finishes; an interrupted run is offered as Finish', async t => {
  const r = await rig(t);
  await r.service.setup();
  const run = r.call('launcher:encrypt', r.folder);
  await r.call('launcher:encryptPause');
  const out = await run;
  assert.ok(['paused', 'done'].includes(out.status));
  if (out.status === 'paused') {
    assert.equal((await r.call('launcher:encryptCheck', r.folder)).action, 'finish');
    assert.equal((await r.call('launcher:encrypt', r.folder)).status, 'done');
  }
});

test('encryption is offered once, when a folder first becomes a vault; a vault opened before opens as it is until Settings asks', async t => {
  const r = await rig(t);
  await r.service.setup();
  assert.equal((await r.call('launcher:encryptCheck', r.folder)).action, 'encrypt');       // never opened: offered
  r.setState({ recentVaults: [r.folder] });
  assert.deepEqual(await r.call('launcher:encryptCheck', r.folder), { action: 'open' });   // opened before: not again
  r.forced.add(r.folder);                                                                   // Settings → Encrypt a folder
  assert.equal((await r.call('launcher:encryptCheck', r.folder)).action, 'encrypt');
  assert.deepEqual(await r.call('launcher:encryptCheck', r.folder), { action: 'open' });   // the ask is used up
});
