'use strict';
/*
 * Sharing a folder never removes anything in it (2026-10-05). Sharing a vault once trashed 3,591 of
 * a person's files: one note's name was longer than the 120 characters paths were held to, its
 * import threw, the import loop gave up on everything after it, and the first permission
 * generation then trashed every file it had not taken in. Now a name may be as long as the Mac
 * allows, a file that cannot be shared is skipped and named with the reason, and nothing in the
 * folder is ever removed to make sharing work.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');

const protection = {
  encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'),
  decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, ''),
};
const LONG = 'Evald Ilyenkov - The Materialist Substantiation of the Method of Ascent from the Abstract to the Concrete in Marx - 1960 (AI).md';

async function files(root) {
  const out = [];
  const walk = async (dir) => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      if (e.isDirectory()) await walk(path.join(dir, e.name)); else out.push(path.relative(root, path.join(dir, e.name)));
    }
  };
  await walk(root);
  return out.sort();
}

test('sharing a folder with a long name, an unshareable name and an unreadable file removes nothing, shares the rest, and says why', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-never-deletes-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const trashed = [];
  const service = await new CollabService({ dataDir: path.join(base, 'collab'), protection, trash: async (abs) => { trashed.push(abs); }, network: { bootstrap: testnet.bootstrap, host: '127.0.0.1' }, sweepMs: 60000 }).start();
  t.after(async () => { await service.close(); await testnet.destroy(); await fs.chmod(path.join(base, 'Vault', 'A unreadable.md'), 0o600).catch(() => {}); await fs.rm(base, { recursive: true, force: true }); });

  const root = path.join(base, 'Vault');
  await fs.mkdir(path.join(root, 'Outputs'), { recursive: true });
  // First in the folder: a file that cannot be read. Then a name shared vaults cannot carry, the long title, and many more.
  // Windows has neither: NTFS reads a colon as a stream name, and chmod cannot make a file unreadable.
  const posix = process.platform !== 'win32';
  if (posix) {
    await fs.writeFile(path.join(root, 'A unreadable.md'), 'private');
    await fs.chmod(path.join(root, 'A unreadable.md'), 0o000);
    await fs.writeFile(path.join(root, 'Outputs', 'Draft: one.md'), 'a colon');
  }
  await fs.writeFile(path.join(root, 'Outputs', LONG), 'a long title');
  for (let i = 0; i < 60; i += 1) await fs.writeFile(path.join(root, 'Outputs', `Note ${String(i).padStart(2, '0')}.md`), `note ${i}`);
  await fs.writeFile(path.join(root, 'Paper.pdf'), '%PDF-1.4');
  const before = await files(root);

  const { id } = await service.createShared({ root, name: 'Vault', alias: 'Me' });
  const shared = service.live(id);
  await shared.bridge.reconcile(); // a sweep after start, as the app's timer would

  assert.deepEqual(trashed, [], 'nothing is ever trashed to make sharing work');
  assert.deepEqual(await files(root), before, 'every file is still where it was');
  const live = shared.docs.live().map(([, entry]) => entry.path);
  assert.ok(live.includes(`Outputs/${LONG}`), 'a name of 128 characters is shared');
  assert.equal(live.filter((p) => /^Outputs\/Note \d\d\.md$/.test(p)).length, 60, 'one bad file never stops the rest');
  assert.ok(live.includes('Paper.pdf'));
  const status = await service.status(id);
  const why = Object.fromEntries(status.notShared.map((f) => [f.path, f.reason]));
  if (posix) {
    assert.match(why['Outputs/Draft: one.md'], /colon/);
    assert.match(why['A unreadable.md'], /EACCES|permission/i);
  }
  assert.equal(status.notSharedCount, posix ? 2 : 0);
});
