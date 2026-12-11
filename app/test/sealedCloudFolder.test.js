'use strict';
/* Plan 06 §5.2 and stage 5: one sealed vault in a cloud folder, opened on two computers. Each writes only its own
   journal folder; each sees the other's changes without reopening, and two edits of one note keep both. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const header = require('../src/main/sealed/header');
const { random } = require('../src/main/sealed/crypto');

const until = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); }
  return false;
};

async function twoComputers(t) {
  const dir = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'cloud-')), 'Vault');
  const recoveryKey = random(32), keyA = random(32), keyB = random(32);
  const a = await SealedBackend.create(dir, { deviceId: 'mac-a', unlockKey: keyA, recoveryKey });
  // The second Mac has no wrap yet: it opens once with the recovery key, which adds its own wrap. Locks from
  // "another computer" never block, so it opens the same folder while the first still has it open.
  await fs.writeFile(path.join(dir, 'integra-vault.lock'), JSON.stringify({ pid: 1, host: 'other-mac', since: '' }));
  const b = await SealedBackend.open(dir, { deviceId: 'mac-b', unlockKey: keyB, recoveryKey });
  t.after(async () => { await a.close(); await b.close(); await fs.rm(path.dirname(dir), { recursive: true, force: true }); });
  return { a, b, dir };
}

test('each computer writes only its own journal folder', async (t) => {
  const { a, b, dir } = await twoComputers(t);
  await a.write('From A.md', 'a');
  await b.write('From B.md', 'b');
  const folders = (await fs.readdir(path.join(dir, 'journal'))).sort();
  assert.deepEqual(folders, ['mac-a', 'mac-b']);
  const head = await header.readHeader(dir);
  assert.deepEqual(head.wraps.filter((w) => w.kind === 'device').map((w) => w.device).sort(), ['mac-a', 'mac-b']);
});

test("the other computer's changes appear without reopening", async (t) => {
  const { a, b } = await twoComputers(t);
  a.watchOthers({ pollMs: 100, debounceMs: 20 });
  let refreshed = 0;
  a.on('refresh', () => { refreshed += 1; });
  await b.write('Notes/From B.md', 'hello from b');
  assert.ok(await until(() => a.exists('Notes/From B.md')), 'A never saw B\'s note');
  assert.equal((await a.read('Notes/From B.md')).toString(), 'hello from b');
  assert.ok(refreshed >= 1);
});

test('two computers editing one note offline keep both versions', async (t) => {
  const { a, b } = await twoComputers(t);
  await a.write('Plan.md', 'base');
  await b.refresh();
  await a.write('Plan.md', 'edit on A');
  await b.write('Plan.md', 'edit on B');
  await a.refresh(); await b.refresh();
  const names = a.list().map((f) => f.path).sort();
  assert.ok(names.includes('Plan.md'));
  assert.ok(names.some((n) => /^Plan \(conflicted copy\)\.md$/.test(n)), names.join(', '));
  const texts = new Set([(await a.read('Plan.md')).toString(), (await a.read(names.find((n) => n.includes('conflicted')))).toString()]);
  assert.deepEqual(texts, new Set(['edit on A', 'edit on B']));
  assert.deepEqual(b.list().map((f) => f.path).sort(), names, 'both computers agree');
});
