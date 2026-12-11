'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const objects = require('../src/main/sealed/object');
const recoveryCode = require('../src/main/sealed/recoveryKey');
const { random } = require('../src/main/sealed/crypto');

const TOOL = path.join(__dirname, '..', 'tools', 'integra-unseal', 'unseal.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sealed-u-'));
const unseal = (vault, out, key) => spawnSync(process.execPath, [TOOL, vault, out, '--key', key], { encoding: 'utf8' });
const tree = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tree(path.join(dir, e.name), base) : [[path.relative(base, path.join(dir, e.name)), fs.readFileSync(path.join(dir, e.name))]]));

test('the recovery key round-trips as 13 groups of 4', () => {
  const key = random(32); const text = recoveryCode.encode(key);
  assert.match(text, /^([A-Z2-7]{4}-){12}[A-Z2-7]{4}$/);
  assert.deepEqual(recoveryCode.decode(text.toLowerCase().replace(/-/g, ' ')), key);
  assert.deepEqual(recoveryCode.decode(key.toString('hex')), key);
  assert.throws(() => recoveryCode.decode('nope'), { code: 'bad-key' });
});

test('the standalone tool writes the same files the app shows, byte for byte', async () => {
  const root = tmp(); const dir = path.join(root, 'v'); const recoveryKey = random(32);
  const b = await SealedBackend.create(dir, { deviceId: 'dev-a', unlockKey: random(32), recoveryKey });
  const big = crypto.randomBytes(65536 * 2 + 77);
  await b.write('Notes/Plan.md', '# Plan\nüñí'); await b.write('Papers/book.pdf', big); await b.write('Notes/Plan.md', '# Plan v2');
  await b.write('gone.md', 'deleted one'); await b.remove('gone.md'); await b.write('empty.md', '');
  const expected = new Map();
  for (const e of b.list()) expected.set(e.path, await b.read(e.path));
  expected.set('Recently deleted/gone.md', Buffer.from('deleted one'));
  await b.close();
  const out = path.join(root, 'out');
  const run = unseal(dir, out, recoveryCode.encode(recoveryKey));
  assert.equal(run.status, 0, run.stderr);
  const got = new Map(tree(out).map(([p, d]) => [p.split(path.sep).join('/'), d]));
  assert.deepEqual([...got.keys()].sort(), [...expected.keys()].sort());
  for (const [p, data] of expected) assert.deepEqual(got.get(p), data, p);
});

test('the tool rebuilds from objects alone when every journal is gone', async () => {
  const root = tmp(); const dir = path.join(root, 'v'); const recoveryKey = random(32);
  const b = await SealedBackend.create(dir, { deviceId: 'dev-a', unlockKey: random(32), recoveryKey });
  await b.write('n.md', 'old', { mtime: 1000 }); await b.write('n.md', 'new', { mtime: 2000 });
  await b.close();
  fs.rmSync(path.join(dir, 'journal'), { recursive: true });
  const out = path.join(root, 'out');
  assert.equal(unseal(dir, out, recoveryKey.toString('hex')).status, 0);
  assert.equal(fs.readFileSync(path.join(out, 'n.md'), 'utf8'), 'new');
  assert.equal(fs.readFileSync(path.join(out, 'Older versions', 'n.md (1)'), 'utf8'), 'old');
});

test('a wrong key or a hostile path in the vault writes nothing outside the output folder', async () => {
  const root = tmp(); const dir = path.join(root, 'v'); const recoveryKey = random(32);
  const b = await SealedBackend.create(dir, { deviceId: 'dev-a', unlockKey: random(32), recoveryKey });
  await objects.writeObject(dir, { key: b.vbk, path: '../escaped.md', source: 'evil' });
  await b.close();
  const wrong = unseal(dir, path.join(root, 'o1'), random(32).toString('hex'));
  assert.notEqual(wrong.status, 0);
  const hostile = unseal(dir, path.join(root, 'o2'), recoveryKey.toString('hex'));
  assert.notEqual(hostile.status, 0);
  assert.match(hostile.stderr, /unsafe path/);
  assert.ok(!fs.existsSync(path.join(root, 'escaped.md')));
});
