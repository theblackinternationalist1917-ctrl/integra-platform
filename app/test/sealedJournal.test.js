'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const objects = require('../src/main/sealed/object');
const { random } = require('../src/main/sealed/crypto');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sealed-j-'));
const mulberry = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/** Copy what a cloud folder would carry from one vault folder to another (objects and journals, never overwriting). */
function sync(from, to) {
  for (const sub of ['objects', 'journal']) fs.cpSync(path.join(from, sub), path.join(to, sub), { recursive: true, force: false, errorOnExist: false });
}

async function twoDevices() {
  const root = tmp(); const unlockA = random(32); const recoveryKey = random(32);
  const dirA = path.join(root, 'a');
  const a0 = await SealedBackend.create(dirA, { deviceId: 'dev-a', unlockKey: unlockA, recoveryKey });
  await a0.write('shared.md', 'v0');
  await a0.close();
  const dirB = path.join(root, 'b');
  fs.cpSync(dirA, dirB, { recursive: true });
  const a = await SealedBackend.open(dirA, { deviceId: 'dev-a', unlockKey: unlockA });
  const b = await SealedBackend.open(dirB, { deviceId: 'dev-b', unlockKey: random(32), recoveryKey });
  return { dirA, dirB, a, b };
}

test('two devices editing one note offline keep both versions, and agree afterwards', async () => {
  const { dirA, dirB, a, b } = await twoDevices();
  await a.write('shared.md', 'from A'); await b.write('shared.md', 'from B');
  sync(dirA, dirB); sync(dirB, dirA);
  await a.refresh(); await b.refresh();
  const view = async (x) => Object.fromEntries(await Promise.all(x.list().map(async (e) => [e.path, (await x.read(e.path)).toString()])));
  const va = await view(a); const vb = await view(b);
  assert.deepEqual(va, vb);
  assert.equal(Object.keys(va).length, 2);
  assert.deepEqual(Object.values(va).sort(), ['from A', 'from B']);
  assert.ok(Object.keys(va).some((p) => p === 'shared (conflicted copy).md'));
  await a.close(); await b.close();
});

test('a delete does not discard an edit it never saw', async () => {
  const { dirA, dirB, a, b } = await twoDevices();
  await a.remove('shared.md'); await b.write('shared.md', 'edited on B');
  sync(dirA, dirB); sync(dirB, dirA);
  await a.refresh(); await b.refresh();
  for (const x of [a, b]) assert.equal((await x.read('shared.md')).toString(), 'edited on B');
  await a.close(); await b.close();
});

test('an edit made after seeing the other device\'s edit is not a conflict', async () => {
  const { dirA, dirB, a, b } = await twoDevices();
  await a.write('shared.md', 'A1');
  sync(dirA, dirB); await b.refresh();
  await b.write('shared.md', 'B saw A1');
  sync(dirB, dirA); await a.refresh();
  assert.equal(a.list().length, 1);
  assert.equal((await a.read('shared.md')).toString(), 'B saw A1');
  await a.close(); await b.close();
});

test('a half-copied journal record or object is retried, not shown damaged', async () => {
  const { dirA, dirB, a, b } = await twoDevices();
  await a.write('late.md', 'arrives late');
  sync(dirA, dirB);
  const rec = path.join(dirB, 'journal', 'dev-a', '0000000002.ijr');
  const full = fs.readFileSync(rec); fs.writeFileSync(rec, full.subarray(0, 20));
  await b.refresh();
  assert.equal(b.exists('late.md'), false); assert.equal(b.problems.length, 1);
  fs.writeFileSync(rec, full);
  await b.refresh();
  assert.equal((await b.read('late.md')).toString(), 'arrives late'); assert.equal(b.problems.length, 0);
  await a.close(); await b.close();
});

test('random write, move, delete, restore and crash sequences always match a model', async () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const rand = mulberry(seed);
    const root = tmp(); const unlockKey = random(32); const recoveryKey = random(32);
    const dir = path.join(root, 'v');
    let backend = await SealedBackend.create(dir, { deviceId: 'dev-a', unlockKey, recoveryKey });
    const model = new Map(); const trash = []; const orphans = [];
    const names = ['a.md', 'b.md', 'dir/c.md', 'dir/d.md', 'e.pdf'];
    for (let step = 0; step < 60; step += 1) {
      const name = names[Math.floor(rand() * names.length)];
      const roll = rand();
      if (roll < 0.4) { const body = `s${seed} step ${step}`; await backend.write(name, body); model.set(name, body); }
      else if (roll < 0.55 && model.has(name)) { await backend.remove(name); trash.push([name, model.get(name)]); model.delete(name); }
      else if (roll < 0.7) {
        const target = names[Math.floor(rand() * names.length)];
        if (model.has(name) && !model.has(target) && target !== name) { await backend.move(name, target); model.set(target, model.get(name)); model.delete(name); }
      } else if (roll < 0.8) {
        const at = trash.findIndex(([p]) => p === name);
        if (at >= 0 && !model.has(name)) { await backend.restore(name); model.set(name, trash[at][1]); trash.splice(at, 1); }
      } else if (roll < 0.85) {
        const body = `orphan ${step}`; const orphanPath = `crash/${step}.md`;
        await objects.writeObject(dir, { key: backend.vbk, path: orphanPath, source: body });
        orphans.push([`Recovered files/${orphanPath}`, body]);
      } else if (roll < 0.95) {
        await backend.close();
        backend = await SealedBackend.open(dir, { deviceId: 'dev-a', unlockKey });
        const { recovered } = await backend.recover();
        for (const r of recovered) { const o = orphans.find(([p]) => p === r.path); assert.ok(o, r.path); model.set(o[0], o[1]); }
        orphans.length = 0;
      } else if (backend.journal.snapshot) await backend.journal.snapshot();
      const have = Object.fromEntries(await Promise.all(backend.list().map(async (e) => [e.path, (await backend.read(e.path)).toString()])));
      assert.deepEqual(have, Object.fromEntries(model), `seed ${seed} step ${step}`);
    }
    await backend.close();
  }
});

test('snapshots happen on their own every N records, not on every record after that', async () => {
  const root = tmp(); const dir = path.join(root, 'v'); const unlockKey = random(32);
  const b = await SealedBackend.create(dir, { deviceId: 'dev-a', unlockKey, recoveryKey: random(32) });
  b.journal.limits = { records: 4, bytes: 1e9 };
  let snapshots = 0; const original = b.journal.snapshot.bind(b.journal);
  b.journal.snapshot = async () => { snapshots += 1; return original(); };
  for (let i = 0; i < 10; i += 1) await b.write(`n${i}.md`, String(i));
  assert.equal(snapshots, 2);
  assert.equal(b.list().length, 10);
  await b.close();
  const again = await SealedBackend.open(dir, { deviceId: 'dev-a', unlockKey });
  assert.equal(again.list().length, 10);
  await again.close();
});
