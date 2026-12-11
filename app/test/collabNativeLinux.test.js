'use strict';
// Real Linux files and Vault, without the portableFs adapter.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { Vault } = require('../src/main/vault');
const { DocStore } = require('../src/main/collab/store');
const { VaultDocs } = require('../src/main/collab/docs');
const { Bridge } = require('../src/main/collab/bridge');

test('native Linux preserves case and normalization collisions across migration, recasing and restart', { skip: process.platform !== 'linux' }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-native-linux-')), root = path.join(dir, 'vault');
  const seed = { 'Notes/A.md': 'upper', 'Notes/a.md': 'lower', 'Notes/Café.md': 'NFC', 'Notes/Cafe\u0301.md': 'NFD', 'notes/B.md': 'other directory' };
  for (const [rel, body] of Object.entries(seed)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true }); await fs.writeFile(path.join(root, rel), body);
  }
  assert.notEqual((await fs.stat(path.join(root, 'Notes/A.md'))).ino, (await fs.stat(path.join(root, 'Notes/a.md'))).ino);
  const sessions = [];
  const open = async () => {
    const vault = new Vault({ hideOwnWrites: false }); await vault.open(root);
    const store = await new DocStore(path.join(dir, 'data')).open(), docs = await new VaultDocs({ store, vaultId: 'ab'.repeat(16) }).open();
    const errors = [], bridge = new Bridge({ vault, store, docs, trash: abs => fs.rm(abs), onError: e => errors.push(e), sweepMs: 100000 });
    await bridge.start(); clearInterval(bridge.sweepTimer); vault.onExternalChange = null;
    let closed = false;
    const s = { vault, docs, bridge, errors, close: async () => { if (closed) return; closed = true; await bridge.stop({ flush: false }); await docs.close(); await vault.close(); } };
    sessions.push(s); return s;
  };
  t.after(async () => { for (const s of sessions) await s.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const reconcile = s => s.bridge.queue(() => s.bridge.reconcile());
  let s = await open(); await reconcile(s); await reconcile(s);
  const ids = s.docs.live().map(([id]) => id).sort(); assert.equal(ids.length, 5);
  const verify = async () => {
    const bodies = [];
    for (const [id, rel] of s.docs.layout()) {
      const body = await fs.readFile(path.join(root, rel), 'utf8'); bodies.push(body);
      assert.equal((await s.docs.text(id)).getText('body').toString(), body);
    }
    assert.deepEqual(bodies.sort(), Object.values(seed).sort());
    assert.equal(s.bridge.materializationProblems.size, 0); assert.deepEqual(s.errors, []);
  };
  await verify();
  // Moving a collision winner can legitimately assign its old path to another
  // identity. Use the unique leaf to test physical source removal independently.
  const [id, before] = [...s.docs.layout()].find(([, rel]) => rel.endsWith('/B.md')), next = `RECASED/${path.basename(before)}`;
  s.docs.update(id, { path: next }, 'peer'); await reconcile(s);
  assert.equal(s.docs.layout().get(id), next); await assert.rejects(fs.stat(path.join(root, before)), { code: 'ENOENT' });
  await s.close(); s = await open(); await reconcile(s);
  assert.deepEqual(s.docs.live().map(([key]) => key).sort(), ids); await verify();
});
