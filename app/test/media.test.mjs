/*
 * The attachment store.
 *
 * Two things matter here and neither is about images. First, **the link has to be relative
 * to the note**: a note in `meetings/` writing `media/x.png` resolves to
 * `meetings/media/x.png` in every other markdown tool, and the image is broken everywhere
 * but here. Second, **the same bytes must produce the same file**, because that is the whole
 * mechanism by which pasting one diagram into six notes costs one file rather than six.
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { Media, linkFrom, resolveLink, MEDIA_DIR } = require('../src/main/media.js');
const { Vault } = require('../src/main/vault.js');
const temporaryVaults = [];
after(async () => {
  for (const vault of temporaryVaults) { const root = vault.root; await vault.close(); await fs.rm(root, { recursive: true, force: true }); }
});

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

/** A vault backed by a real temp directory — the store writes real files. */
async function tempVault() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-media-'));
  const vault = new Vault();
  await vault.open(root);
  temporaryVaults.push(vault);
  return vault;
}

// --- links ---------------------------------------------------------------------------------

test('a note at the root links straight into media/', () => {
  assert.equal(linkFrom('note.md', 'media/abc.png'), 'media/abc.png');
});

test('a note in a subfolder climbs out first', () => {
  // Without the `../` every other markdown tool looks in `meetings/media/` and finds nothing.
  assert.equal(linkFrom('meetings/weekly.md', 'media/abc.png'), '../media/abc.png');
  assert.equal(linkFrom('a/b/c.md', 'media/abc.png'), '../../media/abc.png');
});

test('links resolve back to where they came from', () => {
  for (const note of ['note.md', 'meetings/weekly.md', 'a/b/c.md']) {
    const link = linkFrom(note, 'media/abc.png');
    assert.equal(resolveLink(note, link), 'media/abc.png', `round trip failed for ${note}`);
  }
});

test('a percent-encoded link resolves to the real name', () => {
  assert.equal(resolveLink('note.md', 'media/a%20b.png'), 'media/a b.png');
});

// --- storing -------------------------------------------------------------------------------

test('storing writes one file, named for its contents', async () => {
  const vault = await tempVault();
  const media = new Media(vault);

  const first = await media.store(PNG, 'image/png', 'note.md');
  assert.match(first.path, new RegExp(`^${MEDIA_DIR}/[0-9a-f]{16}\\.png$`));
  assert.equal(first.deduped, false);
  assert.equal(first.bytes, PNG.length);
  assert.equal(await fs.readFile(vault.resolve(first.path)).then((b) => b.equals(PNG)), true);
});

test('the same bytes twice is one file', async () => {
  const vault = await tempVault();
  const media = new Media(vault);

  const first = await media.store(PNG, 'image/png', 'note.md');
  const second = await media.store(PNG, 'image/png', 'other.md');

  assert.equal(second.path, first.path, 'same contents, same name');
  assert.equal(second.deduped, true);
  assert.deepEqual((await media.list()).map((f) => f.path), [first.path]);
});

test('different bytes get different names', async () => {
  const vault = await tempVault();
  const media = new Media(vault);
  const a = await media.store(PNG, 'image/png', 'note.md');
  const b = await media.store(Buffer.concat([PNG, Buffer.from([1])]), 'image/png', 'note.md');
  assert.notEqual(a.path, b.path);
});

test('the link is relative to the note that asked for it', async () => {
  const vault = await tempVault();
  const media = new Media(vault);
  const stored = await media.store(PNG, 'image/png', 'meetings/weekly.md');
  assert.ok(stored.link.startsWith('../media/'), stored.link);
});

test('the extension comes from the type, never from a filename', async () => {
  const vault = await tempVault();
  const media = new Media(vault);
  const stored = await media.store(PNG, 'image/jpeg', 'note.md');
  assert.ok(stored.path.endsWith('.jpg'), 'a jpeg is stored as .jpg whatever it was called');
});

test('an unsupported type is refused rather than stored blind', async () => {
  const vault = await tempVault();
  const media = new Media(vault);
  await assert.rejects(() => media.store(PNG, 'application/x-msdownload', 'note.md'),
    /unsupported attachment type/);
  await assert.rejects(() => media.store(PNG, '', 'note.md'), /unsupported/);
});

test('empty bytes are refused', async () => {
  const vault = await tempVault();
  const media = new Media(vault);
  await assert.rejects(() => media.store(Buffer.alloc(0), 'image/png', 'note.md'), /nothing/);
});

test('listing an empty vault is empty, not an error', async () => {
  const vault = await tempVault();
  assert.deepEqual(await new Media(vault).list(), []);
});

test('half-written files are never listed', async () => {
  // `store` writes to a `.tmp` name and renames, so a crash mid-write cannot leave a file
  // under a hash that lies about its contents. Anything left over stays out of the listing.
  const vault = await tempVault();
  const media = new Media(vault);
  await media.store(PNG, 'image/png', 'note.md');
  await fs.writeFile(path.join(media.dir, 'partial.png.tmp'), 'nope');
  assert.deepEqual((await media.list()).filter((f) => f.path.endsWith('.tmp')), []);
});

test('a predictable temporary symlink cannot redirect stored attachment bytes', async t => {
  const { Vault } = require('../src/main/vault');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-media-symlink-'));
  const vaultDir = path.join(root, 'vault'); await fs.mkdir(vaultDir); await fs.mkdir(path.join(vaultDir, 'media'));
  const v = new Vault(); await v.open(vaultDir);
  t.after(async () => { await v.close(); await fs.rm(root, { recursive: true, force: true }); });
  const outside = path.join(root, 'outside'); await fs.writeFile(outside, 'CANARY');
  const hash = require('node:crypto').createHash('sha256').update(PNG).digest('hex').slice(0, 16);
  await fs.symlink(outside, path.join(vaultDir, 'media', `${hash}.png.${process.pid}.tmp`));
  const result = await new Media(v).store(PNG, 'image/png', 'note.md');
  assert.equal(await fs.readFile(outside, 'utf8'), 'CANARY');
  assert.deepEqual(await fs.readFile(v.resolve(result.path)), PNG);
});
