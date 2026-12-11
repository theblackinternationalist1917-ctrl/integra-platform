'use strict';
/*
 * An edit that lands in the folder while sync is writing or recording the same file, as happens on
 * slow computers: it must stay in the folder and reach the other members, never be taken as synced.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Vault } = require('../src/main/vault');
const { until, room, connect } = require('./collabRoom');

test('an edit landing while permissions write a note into the folder is not taken as already synced', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Two.md': 'two\n' });
  const b = await r.member('bob');
  // On a slow computer, the moment between activation writing Bob's note and recording it: Bob edits.
  const create = Vault.prototype.create;
  Vault.prototype.create = async function (rel, ...rest) {
    const result = await create.call(this, rel, ...rest);
    if (this.root === b.root && rel === 'Two.md') { Vault.prototype.create = create; await fs.writeFile(path.join(b.root, rel), 'two, by bob\n'); }
    return result;
  };
  t.after(() => { Vault.prototype.create = create; });
  connect(a, b);
  await until(async () => (await a.read('Two.md')) === 'two, by bob\n');
});

test('a note edited as permissions place it stays edited, and the edit reaches the others', async (t) => {
  const r = await room(t);
  const a = await r.member('alice', { 'Two.md': 'two\n' });
  const b = await r.member('bob');
  // Bob edits the note while activation reads back the copy it just placed (readHandle's check).
  const read = Vault.prototype.read;
  Vault.prototype.read = async function (rel, ...rest) {
    if (this.root === b.root && rel === 'Two.md' && (await fs.readFile(path.join(b.root, rel), 'utf8').catch(() => null)) === 'two\n') {
      Vault.prototype.read = read;
      await fs.writeFile(path.join(b.root, rel), 'two, by bob\n');
      throw new Error('Note changed while reading; try again');
    }
    return read.call(this, rel, ...rest);
  };
  t.after(() => { Vault.prototype.read = read; });
  connect(a, b);
  await until(async () => (await a.read('Two.md')) === 'two, by bob\n', 20000);
  assert.equal(await b.read('Two.md'), 'two, by bob\n');
});

test('an image edited just as a version from a member is put in place is not taken as already synced', async (t) => {
  const r = await room(t), first = Buffer.from('first image'), second = Buffer.from('second image, by alice');
  const a = await r.member('alice', { 'Photo.png': first });
  const b = await r.member('bob');
  const read = (m) => fs.readFile(path.join(m.root, 'Photo.png')).catch(() => Buffer.alloc(0));
  connect(a, b);
  await until(async () => (await read(b)).equals(first));
  // Bob edits the image the moment Alice's new version lands in his folder.
  const rename = fs.rename, target = path.join(b.root, 'Photo.png');
  fs.rename = async (from, to) => {
    await rename(from, to);
    if (to === target) { fs.rename = rename; await fs.writeFile(target, 'edited by bob, longer'); }
  };
  t.after(() => { fs.rename = rename; });
  await fs.writeFile(path.join(a.root, 'Photo.png'), second);
  await until(async () => (await read(a)).toString() === 'edited by bob, longer');
});
