'use strict';
/* Plan 06 stage 4: the app's own text files (memory, instructions) are sealed under the app key once keys exist;
   before that they stay plain, and a plain file moves in sealed, compared, then removed. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const appFiles = require('../src/main/appFiles');
const { KeyService } = require('../src/main/sealed/keyService');
const { MemoryStore } = require('../src/main/memoryStore');

const walk = async (dir) => (await fs.readdir(dir, { recursive: true }).catch(() => [])).map((f) => path.join(dir, f));
async function setup(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'appfiles-'));
  const service = await KeyService.create({ dir: base, protection: { available: () => true, encrypt: (b) => Buffer.from(b), decrypt: (b) => Buffer.from(b) } });
  service.appDir = base;
  t.after(async () => { appFiles.use(null); await fs.rm(base, { recursive: true, force: true }); });
  return { base, service };
}

test('before keys exist a file stays plain', async (t) => {
  const { base, service } = await setup(t);
  appFiles.use(service, base);
  const file = path.join(base, 'memory.json');
  await appFiles.writeText(file, '{"a":1}');
  assert.equal(await fs.readFile(file, 'utf8'), '{"a":1}');
  assert.equal(await appFiles.readText(file), '{"a":1}');
  assert.equal(await appFiles.readText(path.join(base, 'none.json')), undefined);
});

test('with keys it is sealed, reads back, and a plain file moves in', async (t) => {
  const { base, service } = await setup(t);
  appFiles.use(service, base);
  const file = path.join(base, 'instructions.json');
  await fs.writeFile(file, '{"secret-before":1}');
  await service.setup({});
  assert.equal(await appFiles.readText(file), '{"secret-before":1}');
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  await appFiles.writeText(file, '{"secret-after":2}');
  assert.equal(await appFiles.readText(file), '{"secret-after":2}');
  for (const f of await walk(base)) {
    const bytes = await fs.readFile(f).catch(() => null);
    if (bytes) assert.ok(!bytes.includes('secret-'), `${f} holds the text`);
  }
  await service.lock();
  await assert.rejects(appFiles.readText(file), { code: 'locked' });
});

test('the memory store keeps its facts sealed', async (t) => {
  const { base, service } = await setup(t);
  appFiles.use(service, base);
  await service.setup({});
  const tasks = { base, identity: { resolve: async () => {} }, file: () => path.join(base, 'k.json') };
  const store = new MemoryStore(tasks, async () => '');
  const data = await store.raw();
  data.facts.push({ id: 'x', scope: 'app', vault: null, source: null, text: 'distinctive-fact-text' });
  data.revision++;
  await appFiles.writeText(store.file, JSON.stringify(data));
  assert.equal((await new MemoryStore(tasks, async () => '').raw()).facts[0].text, 'distinctive-fact-text');
  for (const f of await walk(base)) {
    const bytes = await fs.readFile(f).catch(() => null);
    if (bytes) assert.ok(!bytes.includes('distinctive-fact-text'), `${f} holds the text`);
  }
});

test('readJson, list, move and remove work over sealed and plain files', async (t) => {
  const { base, service } = await setup(t);
  appFiles.use(service, base);
  const dir = path.join(base, 'goals', 'courses');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'plain.json'), '{"keep":"secret-plain"}');
  await service.setup({});
  await appFiles.writeText(path.join(dir, 'new.json'), '{"keep":"secret-new"}');
  assert.deepEqual(await appFiles.list(dir), ['new.json', 'plain.json']);
  assert.deepEqual(await appFiles.readJson(path.join(dir, 'plain.json'), () => null), { keep: 'secret-plain' });
  assert.equal(await appFiles.move(path.join(dir, 'new.json'), path.join(base, 'goals', 'removed', 'new-1.json')), true);
  assert.equal(await appFiles.move(path.join(dir, 'new.json'), path.join(base, 'x.json')), false);
  assert.deepEqual(await appFiles.list(dir), ['plain.json']);
  await appFiles.writeText(path.join(dir, 'bad.json'), 'not json secret-bad');
  assert.equal(await appFiles.readJson(path.join(dir, 'bad.json'), () => 'fallback'), 'fallback');
  assert.equal(await appFiles.readText(path.join(dir, 'bad.json')), undefined);
  assert.ok((await appFiles.list(dir)).some((n) => n.startsWith('bad.json.unreadable-')));
  await appFiles.remove(path.join(dir, 'plain.json'));
  assert.equal(await appFiles.readText(path.join(dir, 'plain.json')), undefined);
  for (const f of await walk(base)) {
    const bytes = await fs.readFile(f).catch(() => null);
    if (bytes) assert.ok(!bytes.includes('secret-'), `${f} holds the text`);
  }
});
