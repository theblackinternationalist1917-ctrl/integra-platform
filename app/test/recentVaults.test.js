'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { listVaults, shortPath } = require('../src/main/recentVaults');

test('a path in the home folder is shown from ~, and a deep one by its last two folders', { skip: process.platform === 'win32' && 'POSIX paths; Windows below' }, () => {
  assert.equal(shortPath('/Users/a/Notes', '/Users/a'), '~/Notes');
  assert.equal(shortPath('/Users/a/Documents/Notes', '/Users/a'), '~/Documents/Notes');
  assert.equal(shortPath('/Users/a/Projects/Reading/Capital', '/Users/a'), '…/Reading/Capital');
  assert.equal(shortPath('/Volumes/Drive/Vaults/Work', '/Users/a'), '…/Vaults/Work');
  // A sibling that merely shares the prefix is not in the home folder.
  assert.equal(shortPath('/Users/ab/Notes', '/Users/a'), '/Users/ab/Notes');
});

test('Windows paths are shortened the same way, with its own separator', { skip: process.platform !== 'win32' }, () => {
  assert.equal(shortPath('C:\\Users\\a\\Notes', 'C:\\Users\\a'), '~\\Notes');
  assert.equal(shortPath('C:\\Users\\a\\Projects\\Reading\\Capital', 'C:\\Users\\a'), '…\\Reading\\Capital');
  assert.equal(shortPath('D:\\Vaults\\Work', 'C:\\Users\\a'), 'D:\\Vaults\\Work');
});

test('rows keep their order, mark the last vault and flag a missing folder instead of dropping it', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-recent-'));
  const here = path.join(home, 'Writing');
  fs.mkdirSync(here);
  const gone = path.join(home, 'Gone');
  const rows = await listVaults({ recentVaults: [here, gone, 'relative/path', 42], lastVault: here }, home);
  assert.deepEqual(rows, [
    { root: here, name: 'Writing', where: `~${path.sep}Writing`, last: true, exists: true },
    { root: gone, name: 'Gone', where: `~${path.sep}Gone`, last: false, exists: false },
  ]);
  assert.deepEqual(await listVaults({}, home), []);
});

test('removing a vault from the list persists across reloads, keeps its files and clears only its last-vault marker', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-forget-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const gone = path.join(dir, 'Gone'), here = path.join(dir, 'Here'), file = path.join(dir, 'state.json');
  fs.mkdirSync(here); fs.writeFileSync(path.join(here, 'note.md'), 'keep');
  const prefs = { theme: 'dark' };
  fs.writeFileSync(file, JSON.stringify({ recentVaults: [gone, here, gone], lastVault: gone, prefs }));
  const ctx = { loadState: async () => JSON.parse(fs.readFileSync(file)), saveState: async value => fs.writeFileSync(file, JSON.stringify(value)) };
  const { forgetVault } = require('../src/main/recentVaults');
  await forgetVault(ctx, gone);
  assert.deepEqual(await ctx.loadState(), { recentVaults: [here], prefs });
  assert.equal((await listVaults(await ctx.loadState(), dir)).length, 1);
  assert.equal(fs.readFileSync(path.join(here, 'note.md'), 'utf8'), 'keep');
  await assert.rejects(forgetVault(ctx, path.join(dir, 'Unknown')), /remembered list/);
  const other = path.join(dir, 'Other');
  await ctx.saveState({ recentVaults: [here, other], lastVault: here, prefs });
  await forgetVault(ctx, other);
  assert.equal((await ctx.loadState()).lastVault, here);  await forgetVault(ctx, here);
  assert.deepEqual(await ctx.loadState(), { recentVaults: [], prefs });
  assert.equal(fs.readFileSync(path.join(here, 'note.md'), 'utf8'), 'keep', 'an available vault is removed from the list, never from disk');
});
