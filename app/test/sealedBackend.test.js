'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const objects = require('../src/main/sealed/object');
const { random } = require('../src/main/sealed/crypto');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sealed-'));
const keys = () => ({ unlockKey: random(32), recoveryKey: random(32) });
async function fresh(extra = {}) {
  const dir = tmp(); const k = keys();
  const backend = await SealedBackend.create(path.join(dir, 'v'), { deviceId: 'dev-a', ...k, ...extra });
  return { dir: path.join(dir, 'v'), backend, ...k };
}
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

test('a new vault shows Finder only a README, a header and opaque folders', async () => {
  const { dir, backend } = await fresh();
  await backend.write('Notes/Secret plan.md', '# the launch is on Friday');
  await backend.close();
  assert.deepEqual(fs.readdirSync(dir).sort(), ['README.txt', 'integra-vault.json', 'journal', 'objects']);
  for (const file of walk(dir)) {
    assert.ok(!fs.readFileSync(file).toString('latin1').includes('Secret plan'), file);
    assert.ok(!fs.readFileSync(file).toString('latin1').includes('launch is on Friday'), file);
  }
});

test('write, read back, reopen with the device key or the recovery key', async () => {
  const { dir, backend, unlockKey, recoveryKey } = await fresh();
  await backend.write('a/b.md', 'hello');
  await backend.close();
  const again = await SealedBackend.open(dir, { deviceId: 'dev-a', unlockKey });
  assert.equal((await again.read('a/b.md')).toString(), 'hello');
  await again.close();
  const fresh2 = random(32);
  const viaRecovery = await SealedBackend.open(dir, { deviceId: 'dev-new', unlockKey: fresh2, recoveryKey });
  assert.equal((await viaRecovery.read('a/b.md')).toString(), 'hello');
  await viaRecovery.close();
  await assert.rejects(SealedBackend.open(dir, { deviceId: 'dev-a', unlockKey: random(32) }), { code: 'locked' });
});

test('large files stream in chunks and range reads touch only what they need', async () => {
  const { backend } = await fresh();
  const big = crypto.randomBytes(65536 * 3 + 1234);
  async function* parts() { for (let i = 0; i < big.length; i += 50000) yield big.subarray(i, i + 50000); }
  await backend.write('big.pdf', parts());
  assert.deepEqual(await backend.read('big.pdf'), big);
  assert.deepEqual(await backend.readRange('big.pdf', 65530, 65600), big.subarray(65530, 65600));
  assert.deepEqual(await backend.readRange('big.pdf', big.length - 10, big.length + 99), big.subarray(big.length - 10));
  const streamed = []; for await (const c of backend.readStream('big.pdf')) streamed.push(c);
  assert.deepEqual(Buffer.concat(streamed), big);
  await backend.write('empty.md', '');
  assert.equal((await backend.read('empty.md')).length, 0);
  await backend.close();
});

test('exactly one chunk and exactly two chunks of data round-trip', async () => {
  const { backend } = await fresh();
  for (const n of [65535, 65536, 65537, 131072]) {
    const data = crypto.randomBytes(n);
    await backend.write(`n${n}`, data);
    assert.deepEqual(await backend.read(`n${n}`), data, String(n));
  }
  await backend.close();
});

test('damage is caught: flipped byte, truncation, swapped object, wrong key', async () => {
  const { dir, backend } = await fresh();
  await backend.write('x.md', crypto.randomBytes(70000));
  await backend.write('y.md', 'other');
  const x = backend.entry('x.md'); const y = backend.entry('y.md');
  const fx = objects.objectPath(dir, x.objectId); const fy = objects.objectPath(dir, y.objectId);
  const original = fs.readFileSync(fx);
  const flipped = Buffer.from(original); flipped[objects.REGION + 100] ^= 1;
  fs.writeFileSync(fx, flipped);
  await assert.rejects(backend.read('x.md'), { code: 'auth' });
  fs.writeFileSync(fx, original.subarray(0, original.length - 5));
  await assert.rejects(backend.read('x.md'), { code: 'incomplete' });
  fs.writeFileSync(fx, original);
  assert.equal((await backend.read('x.md')).length, 70000);
  // a chunk moved to another object's place fails its associated data
  fs.writeFileSync(fy, fs.readFileSync(fx));
  await assert.rejects(backend.read('y.md'), { code: 'auth' });
  await backend.close();
});

test('delete goes to recently deleted and restore brings it back', async () => {
  const { backend } = await fresh();
  await backend.write('n.md', 'one');
  await backend.remove('n.md');
  assert.equal(backend.exists('n.md'), false);
  assert.equal(backend.listTrash().length, 1);
  await backend.restore('n.md');
  assert.equal((await backend.read('n.md')).toString(), 'one');
  await backend.close();
});

test('folders move whole and keep every file', async () => {
  const { backend } = await fresh();
  await backend.write('A/one.md', '1'); await backend.write('A/sub/two.md', '2'); await backend.mkdir('A/empty');
  await backend.move('A', 'B');
  assert.deepEqual(backend.list().map((e) => e.path), ['B/one.md', 'B/sub/two.md']);
  assert.deepEqual(backend.folders(), ['B/empty']);
  assert.equal((await backend.read('B/sub/two.md')).toString(), '2');
  await backend.close();
});

test('bad logical paths are refused', async () => {
  const { backend } = await fresh();
  for (const bad of ['', '../x', 'a/../b', '/abs', 'a//b', 'a\\b', 'a/\u0000b']) assert.throws(() => backend.exists(bad), { code: 'path' }, bad);
  await backend.close();
});

test('a crash between the object and its journal record leaves the object recoverable', async () => {
  const { dir, backend, unlockKey } = await fresh();
  await backend.write('keep.md', 'kept');
  await objects.writeObject(dir, { key: backend.vbk, path: 'Notes/unfinished.md', source: 'typed just before the crash' });
  await backend.close();
  const again = await SealedBackend.open(dir, { deviceId: 'dev-a', unlockKey });
  assert.equal(again.exists('Notes/unfinished.md'), false);
  const { recovered } = await again.recover();
  assert.deepEqual(recovered.map((r) => r.path), ['Recovered files/Notes/unfinished.md']);
  assert.equal((await again.read('Recovered files/Notes/unfinished.md')).toString(), 'typed just before the crash');
  assert.equal((await again.recover()).recovered.length, 0);
  await again.close();
});

test('every journal lost: rebuild brings the newest version of each path back', async () => {
  const { dir, backend, unlockKey } = await fresh();
  await backend.write('n.md', 'old', { mtime: 1000 });
  await backend.write('n.md', 'new', { mtime: 2000 });
  await backend.close();
  fs.rmSync(path.join(dir, 'journal'), { recursive: true });
  const again = await SealedBackend.open(dir, { deviceId: 'dev-a', unlockKey });
  assert.equal(again.list().length, 0);
  await again.recover();
  assert.equal((await again.read('n.md')).toString(), 'new');
  assert.equal((await again.read('Recovered files/n.md')).toString(), 'old');
  await again.close();
});

test('an unreadable journal record is skipped and reported, never treated as empty', async () => {
  const { dir, backend, unlockKey } = await fresh();
  await backend.write('a.md', 'a'); await backend.write('b.md', 'b');
  await backend.close();
  const file = path.join(dir, 'journal', 'dev-a', '0000000002.ijr');
  fs.writeFileSync(file, 'torn');
  const again = await SealedBackend.open(dir, { deviceId: 'dev-a', unlockKey });
  assert.deepEqual(again.list().map((e) => e.path), ['a.md']);
  assert.equal(again.problems.length, 1);
  assert.ok(fs.existsSync(file));
  await again.write('c.md', 'c'); // the damaged sequence number is not reused
  assert.ok(fs.existsSync(path.join(dir, 'journal', 'dev-a', '0000000003.ijr')));
  await again.close();
});

test('a second window on the same vault is refused', async () => {
  const { dir, backend, unlockKey } = await fresh();
  await assert.rejects(SealedBackend.open(dir, { deviceId: 'dev-a', unlockKey }), { code: 'busy' });
  await backend.close();
});

test('a newer format is refused with a plain message', async () => {
  const { dir, backend, unlockKey } = await fresh();
  await backend.close();
  const p = path.join(dir, 'integra-vault.json');
  fs.writeFileSync(p, JSON.stringify({ ...JSON.parse(fs.readFileSync(p, 'utf8')), minReader: 9 }));
  await assert.rejects(SealedBackend.open(dir, { deviceId: 'dev-a', unlockKey }), { code: 'newer' });
});

test('snapshots fold a device\'s records into one file without losing any', async () => {
  const { dir, backend, unlockKey } = await fresh();
  for (let i = 0; i < 12; i += 1) await backend.write(`n${i}.md`, String(i));
  assert.equal(await backend.journal.snapshot(), true);
  await backend.close();
  assert.deepEqual(fs.readdirSync(path.join(dir, 'journal', 'dev-a')), ['0000000012.ijs']);
  const again = await SealedBackend.open(dir, { deviceId: 'dev-a', unlockKey });
  assert.equal(again.list().length, 12);
  await again.write('after.md', 'x');
  assert.ok(fs.existsSync(path.join(dir, 'journal', 'dev-a', '0000000013.ijr')));
  await again.close();
});
