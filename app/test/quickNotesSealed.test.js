'use strict';
/* Plan 06 stage 4: a sealed vault's quick notes are sealed under its key, and notes a vault left in the old
   plain place before it was encrypted move in (sealed, compared, then removed). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Vault } = require('../src/main/vault');
const { QuickNotes } = require('../src/main/quickNotes');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const { random } = require('../src/main/sealed/crypto');

const tmp = (name) => fs.mkdtemp(path.join(os.tmpdir(), name));
async function sealedVault(t) {
  const root = path.join(await tmp('qn-sealed-'), 'v');
  const backend = await SealedBackend.create(root, { deviceId: 'dev', unlockKey: random(32), recoveryKey: random(32) });
  const vault = new Vault();
  await vault.openSealed(backend, root);
  t.after(() => vault.close());
  return vault;
}
const walk = async (dir) => (await fs.readdir(dir, { recursive: true }).catch(() => [])).map((f) => path.join(dir, f));
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);

test('a sealed vault keeps quick notes sealed: nothing in the clear, and they read back', async (t) => {
  const vault = await sealedVault(t);
  const base = await tmp('qn-app-');
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const notes = new QuickNotes(base, vault);
  await notes.save(null, 'distinctive-secret-phrase');
  assert.equal((await new QuickNotes(base, vault).list()).notes[0].text, 'distinctive-secret-phrase');
  await assert.rejects(fs.stat(path.join(base, 'quick-notes')), { code: 'ENOENT' });
  for (const file of await walk(base)) {
    const bytes = await fs.readFile(file).catch(() => null);
    if (bytes) assert.ok(!bytes.includes('distinctive-secret-phrase'), `${file} holds the text`);
  }
});

test('notes a vault left in the plain place move in sealed, and the plain file goes', async (t) => {
  const vault = await sealedVault(t);
  const base = await tmp('qn-app-');
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const plainFile = path.join(base, 'quick-notes', `${hash(vault.root)}.json`);
  await fs.mkdir(path.dirname(plainFile), { recursive: true });
  const now = Date.now();
  await fs.writeFile(plainFile, JSON.stringify({ notes: [{ id: '0123456789abcdef', text: 'before encryption', created: now, updated: now }], sort: 'custom' }));
  const out = await new QuickNotes(base, vault).list();
  assert.equal(out.notes[0].text, 'before encryption');
  await assert.rejects(fs.stat(plainFile), { code: 'ENOENT' });
  assert.equal((await new QuickNotes(base, vault).list()).notes[0].text, 'before encryption', 'now read from the sealed copy');
});
