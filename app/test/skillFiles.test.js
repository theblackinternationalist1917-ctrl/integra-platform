'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { SkillFiles, parse } = require('../src/main/skillFiles');
const { Vault } = require('../src/main/vault');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const { random } = require('../src/main/sealed/crypto');

async function setup(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-skills-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const dir = path.join(base, 'vault'), trashed = [];
  await fs.mkdir(dir);
  const vault = new Vault();
  await vault.open(dir);
  t.after(() => vault.close());
  const files = new SkillFiles(path.join(base, 'app-skills'), async p => { trashed.push(p); await fs.rename(p, path.join(base, `trash-${trashed.length}`)); });
  return { base, vault, dir, files, trashed };
}

test('skills are SKILL.md folders kept out of the notes, per vault or for all vaults', async t => {
  const { base, vault, dir, files } = await setup(t);
  await files.save(vault, { name: 'summarize', description: 'Asked: "summarize" a note', body: 'Lead with the conclusion.', scope: 'vault' });
  await files.save(vault, { name: 'cite', description: 'Writing with sources', body: 'Cite every claim.', scope: 'app' });
  const text = await fs.readFile(path.join(dir, '.integra', 'skills', 'summarize', 'SKILL.md'), 'utf8');
  assert.deepEqual(parse(text, 'summarize'), { name: 'summarize', description: 'Asked: "summarize" a note', body: 'Lead with the conclusion.' });
  assert.ok(await fs.stat(path.join(base, 'app-skills', 'cite', 'SKILL.md')));
  assert.deepEqual((await files.list(vault)).skills.map(s => `${s.scope}/${s.name}`), ['app/cite', 'vault/summarize']);
});

test('renaming moves the folder to the Trash, removing never deletes, and a taken name is refused', async t => {
  const { vault, files, trashed } = await setup(t);
  await files.save(vault, { name: 'draft', description: 'Drafting', body: 'Short sentences.', scope: 'vault' });
  await assert.rejects(files.save(vault, { name: 'draft', description: 'Again', body: 'x', scope: 'vault' }), /already exists/);
  await assert.rejects(files.save(vault, { name: 'Bad Name', description: 'x', body: 'x', scope: 'vault' }), /lowercase/);
  const renamed = await files.save(vault, { name: 'drafting', description: 'Drafting', body: 'Short sentences.', scope: 'vault' }, { name: 'draft', scope: 'vault' });
  assert.deepEqual(renamed.skills.map(s => s.name), ['drafting']);
  assert.equal(trashed.length, 1);
  assert.deepEqual((await files.remove(vault, { name: 'drafting', scope: 'vault' })).skills, []);
  assert.equal(trashed.length, 2);
});

test('on a sealed vault the skills are sealed objects, listed, edited and removed to recently deleted', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-skills-s-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'v');
  const backend = await SealedBackend.create(root, { deviceId: 'dev', unlockKey: random(32), recoveryKey: random(32) });
  const vault = new Vault();
  await vault.openSealed(backend, root);
  t.after(() => vault.close());
  const files = new SkillFiles(path.join(base, 'app'), async () => assert.fail('the OS trash is for plain files'));
  await files.save(vault, { name: 'cite', description: 'Writing with sources', body: 'Cite every claim.', scope: 'vault' });
  assert.deepEqual((await files.list(vault)).skills.map((s) => `${s.scope}/${s.name}`), ['vault/cite']);
  await assert.rejects(files.save(vault, { name: 'cite', description: 'Again', body: 'x', scope: 'vault' }), /already exists/);
  assert.equal((await fs.readFile(path.join(root, 'integra-vault.json'), 'utf8')).includes('cite'), false);
  assert.deepEqual((await files.remove(vault, { name: 'cite', scope: 'vault' })).skills, []);
  assert.equal(backend.listTrash().length, 1);
});
