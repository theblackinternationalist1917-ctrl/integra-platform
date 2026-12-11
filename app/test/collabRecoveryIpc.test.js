'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { registerRecoveryIpc } = require('../src/main/collabRecoveryIpc');

async function fixture(t, maxBytes = 32) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-renderer-recovery-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const shared = { id: 'ab'.repeat(32), dataDir, root: path.join(dataDir, 'vault') };
  await fs.mkdir(shared.root);
  let live = shared, handler;
  const remember = registerRecoveryIpc({ ipcMain: { handle: (_name, fn) => { handler = fn; } }, service: { live: () => live }, maxBytes });
  const opened = { id: shared.id, docId: 'cd'.repeat(16), path: 'Folder/Note.md', requestId: 1, policyHash: 'old', writable: true };
  const save = (text, options = {}) => handler(null, options.docId ?? opened.docId, text, options.requestId ?? opened.requestId, options.policyHash ?? opened.policyHash);
  const dir = path.join(dataDir, shared.id, 'rejected-edits');
  return { shared, opened, remember, save, dir, stop: () => { live = null; } };
}

test('recent writable opens recover privately after policy change, relocation and shared service shutdown', async t => {
  const r = await fixture(t); r.remember(r.opened);
  const originalRoot = r.shared.root;
  r.shared.root = '/moved/shared'; r.shared.dataDir = '/wrong'; r.stop();
  await Promise.all([r.save('unsent text'), r.save('unsent text')]);
  const files = await fs.readdir(r.dir);
  assert.equal(files.length, 2); assert.deepEqual(await fs.readdir(originalRoot), []);
  assert.equal(await fs.readFile(path.join(r.dir, files.find(f => f.endsWith('.content'))), 'utf8'), 'unsent text');
  const metadata = JSON.parse(await fs.readFile(path.join(r.dir, files.find(f => f.endsWith('.json'))), 'utf8'));
  assert.equal(metadata.path, 'Folder/Note.md');
  assert.match(metadata.reason, /Unsent editor edit/);
  if (process.platform !== 'win32') assert.equal((await fs.stat(path.join(r.dir, files[0]))).mode & 0o777, 0o600);
});

test('recovery rejects unknown/read-only opens, forged scope and oversized UTF-8 without writing files', async t => {
  const r = await fixture(t, 8);
  await assert.rejects(r.save('unknown'), /recently open/);
  r.remember({ ...r.opened, writable: false });
  await assert.rejects(r.save('read only'), /recently open/);
  r.remember({ ...r.opened, requestId: 2 });
  for (const options of [{ docId: 'wrong', requestId: 2 }, { policyHash: 'new', requestId: 2 }, { requestId: 3 }]) await assert.rejects(r.save('text', options), /recently open/);
  await assert.rejects(r.save('💚💚💚', { requestId: 2 }), /Invalid editor recovery/);
  await assert.rejects(r.save({}, { requestId: 2 }), /Invalid editor recovery/);
  assert.deepEqual(await fs.readdir(path.dirname(r.dir)).catch(e => e.code === 'ENOENT' ? [] : Promise.reject(e)), []);
});

test('duplicate saves share failures rather than reporting durability early and a failed save can retry', async t => {
  const r = await fixture(t); r.remember(r.opened);
  await fs.mkdir(path.dirname(r.dir), { recursive: true }); await fs.writeFile(r.dir, 'not a directory');
  const failures = await Promise.allSettled([r.save('keep this'), r.save('keep this')]);
  assert.deepEqual(failures.map(r => r.status), ['rejected', 'rejected']);
  await fs.unlink(r.dir); await r.save('keep this'); await r.save('keep this');
  assert.equal((await fs.readdir(r.dir)).length, 2);
});

test('recent opens are bounded while one durable recovery advances to its latest text', async t => {
  const r = await fixture(t); r.remember(r.opened);
  for (let n = 0; n < 4; n++) await r.save(`body ${n}`);
  await r.save('body 3'); await r.save('fifth body');
  assert.equal((await fs.readdir(r.dir)).filter(f => f.endsWith('.content')).length, 1);
  for (let requestId = 2; requestId <= 33; requestId++) r.remember({ ...r.opened, requestId });
  await assert.rejects(r.save('expired'), /recently open/);
  await r.save('latest', { requestId: 33 });
  assert.equal((await fs.readdir(r.dir)).filter(f => f.endsWith('.content')).length, 2);
});
