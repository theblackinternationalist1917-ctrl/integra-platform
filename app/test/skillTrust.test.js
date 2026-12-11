'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Vault } = require('../src/main/vault');
const { VaultHost } = require('../src/main/vaultHost');
const { SkillTrust } = require('../src/main/skillTrust');
const { assertPrivate } = require('./privateFixture');
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-skill-review-'));
  const root = path.join(dir, 'vault'); await fs.mkdir(path.join(root, 'Integra/Skills'), { recursive: true });
  const notes = { 'Integra/Skills/Test.md': '---\nintegra_skill: test\ninstructions: Instructions.md\ntemplate: Template.md\n---\nSkill body.',
    'Instructions.md': 'Reviewed instructions', 'Template.md': 'Reviewed template' };
  for (const [name, text] of Object.entries(notes)) await fs.writeFile(path.join(root, name), text);
  const vault = new Vault(); await vault.open(root);
  const host = new VaultHost(vault, {}); host.skillReview = true;
  const store = new SkillTrust(path.join(dir, 'private/trust.json'));
  t.after(async () => { await vault.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const request = async () => ({ kind: 'skill', files: await Promise.all(Object.keys(notes).map(async name => {
    const note = await host.read(name); return { path: name, revision: note.revision };
  })) });
  return { dir, root, vault, host, store, request };
}
test('a skill is reviewed once locally; any dependency revision requires review again', async t => {
  const f = await fixture(t); let dialogs = 0;
  const dialog = { showMessageBox: async (_w, options) => { dialogs++; assert.match(options.detail, /Reviewed instructions/); assert.match(options.detail, /Reviewed template/); return { response: 1 }; } };
  assert.equal((await f.store.approve(await f.request(), f.host, dialog, {})).approved, true);
  assert.equal((await f.store.approve(await f.request(), f.host, dialog, {})).approved, true);
  assert.equal(dialogs, 1);
  await assertPrivate(f.store.file);
  await fs.writeFile(path.join(f.root, 'Template.md'), 'Reviewed template, changed');
  assert.equal((await f.store.approve(await f.request(), f.host, dialog, {})).approved, true);
  assert.equal(dialogs, 2);
});
test('missing, extra, duplicate and changed dependencies cannot be approved', async t => {
  const f = await fixture(t), r = await f.request();
  for (const files of [r.files.slice(0, 1), [...r.files, r.files[1]], [{ ...r.files[0], revision: '0'.repeat(64) }, ...r.files.slice(1)]])
    await assert.rejects(f.store.prepare({ kind: 'skill', files }, f.host));
  await fs.writeFile(path.join(f.root, 'extra.md'), 'extra');
  const extra = await f.host.read('extra.md');
  await assert.rejects(f.store.prepare({ kind: 'skill', files: [r.files[0], r.files[1], { path: extra.path, revision: extra.revision }] }, f.host), /all dependencies/);
});
test('cancellation, revision change and reset during review save no approval', async t => {
  for (const action of ['cancel', 'change', 'reset']) {
    const f = await fixture(t);
    const dialog = { showMessageBox: async () => {
      if (action === 'change') await fs.writeFile(path.join(f.root, 'Instructions.md'), 'changed');
      if (action === 'reset') f.host.invalidate();
      return { response: action === 'cancel' ? 0 : 1 };
    } };
    const attempt = f.store.approve(await f.request(), f.host, dialog, {});
    if (action === 'cancel') assert.equal((await attempt).approved, false);
    else await assert.rejects(attempt, /changed/);
    await assert.rejects(fs.stat(f.store.file), { code: 'ENOENT' });
  }
});
test('cached approval cannot authorize a changed vault generation', async t => {
  const f = await fixture(t), dialog = { showMessageBox: async () => ({ response: 1 }) };
  const request = await f.request(); await f.store.approve(request, f.host, dialog, {});
  const trusted = f.store.trusted.bind(f.store);
  f.store.trusted = async review => { const result = await trusted(review); await f.vault.open(f.root); return result; };
  await assert.rejects(f.store.approve(request, f.host, dialog, {}), /changed/);
});
test('private approvals cannot be loaded through a symlink', async t => {
  const f = await fixture(t);
  await fs.mkdir(path.dirname(f.store.file));
  const outside = path.join(f.dir, 'outside.json'); await fs.writeFile(outside, '{}', { mode: 0o600 });
  await fs.symlink(outside, f.store.file);
  await assert.rejects(f.store.read());
});

test('forgetting local skill approvals requires a fresh native review', async t => {
  const f = await fixture(t); let dialogs = 0;
  const dialog = { showMessageBox: async () => { dialogs++; return { response: 1 }; } };
  const request = await f.request();
  await f.store.approve(request, f.host, dialog, {}); await f.store.forget();
  await f.store.approve(request, f.host, dialog, {});
  assert.equal(dialogs, 2);
});
