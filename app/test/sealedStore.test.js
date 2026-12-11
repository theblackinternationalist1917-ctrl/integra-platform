'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore, sealedStore, setProvider } = require('../src/main/sealed/store');
const { random } = require('../src/main/sealed/crypto');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sealed-store-'));
const make = () => { const key = random(32); const root = tmp(); return { root, key, store: createStore({ root, getKey: () => key }) }; };
const files = (root) => fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.iob') || f.includes('unreadable'));

test('json round-trips, replaces and lists without showing key names on disk', async () => {
  const { root, store } = make();
  assert.equal(await store.readJson('feeds'), undefined);
  await store.writeJson('feeds', { a: 1 });
  await store.writeJson('feeds', { a: 2 });
  await store.writeJson('cache/day-1', [1, 2, 3]);
  assert.deepEqual(await store.readJson('feeds'), { a: 2 });
  assert.deepEqual(await store.list(), ['cache/day-1', 'feeds']);
  assert.deepEqual(await store.list('cache/'), ['cache/day-1']);
  assert.equal(files(root).length, 2);
  assert.ok(!files(root).join().includes('feeds'));
  await store.remove('cache/day-1');
  assert.deepEqual(await store.list(), ['feeds']);
});

test('streams in and out', async () => {
  const { store } = make();
  async function* chunks() { yield Buffer.from('ab'); yield Buffer.from('cd'); }
  await store.writeStream('blob', chunks());
  const out = []; for await (const c of await store.readStream('blob')) out.push(c);
  assert.equal(Buffer.concat(out).toString(), 'abcd');
  assert.equal(await store.readStream('missing'), undefined);
});

test('damaged data is set aside and reported, never read as empty', async () => {
  const { root, store } = make();
  await store.writeJson('k', { important: true });
  const [file] = files(root);
  const target = path.join(root, file);
  const bytes = fs.readFileSync(target); bytes[2050] ^= 1;
  fs.writeFileSync(target, bytes);
  await assert.rejects(store.readJson('k'), { code: 'unreadable' });
  assert.ok(files(root).some((f) => f.includes('unreadable')));
  assert.equal(await store.readJson('k'), undefined); // the aside copy is kept; a fresh start is explicit
});

test('a wrong key cannot read it, and a locked app throws locked', async () => {
  const { root, store } = make();
  await store.writeJson('k', 1);
  const other = createStore({ root, getKey: () => random(32) });
  assert.equal(await other.readJson('k'), undefined); // different name hash: not even found
  const locked = createStore({ root, getKey: () => { throw Object.assign(new Error('locked'), { code: 'locked' }); } });
  await assert.rejects(locked.readJson('k'), { code: 'locked' });
});

test('concurrent writes to one key land in order', async () => {
  const { store } = make();
  await Promise.all(Array.from({ length: 20 }, (_, i) => store.writeJson('k', i)));
  assert.equal(await store.readJson('k'), 19);
});

test('the scope factory keeps vault and app data apart and needs a provider', async () => {
  assert.throws(() => sealedStore({ scope: 'app', name: 'x' }), { code: 'locked' });
  const dir = tmp(); const keys = { app: random(32), v1: random(32) };
  setProvider({ dir, keyFor: (owner) => keys[owner] });
  const a = sealedStore({ scope: 'app', name: 'plans' }); const v = sealedStore({ vault: 'v1', name: 'news-cache' });
  await a.writeJson('p', 1); await v.writeJson('p', 2);
  assert.equal(await a.readJson('p'), 1); assert.equal(await v.readJson('p'), 2);
  assert.ok(fs.existsSync(path.join(dir, 'sealed', 'app', 'plans')) && fs.existsSync(path.join(dir, 'sealed', 'v1', 'news-cache')));
  assert.throws(() => sealedStore({ vault: '../x', name: 'n' }), { code: 'key' });
  setProvider(null);
});
