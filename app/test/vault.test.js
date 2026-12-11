'use strict';
/*
 * Vault layer tests. The vault is the only code that touches the user's files, so
 * these are the highest-value tests: the path-escape boundary and the conflict guard
 * (no silent clobber) are both things a unit test should never let regress.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Vault } = require('../src/main/vault.js');

const tmpdir = () => fs.mkdtemp(path.join(os.tmpdir(), 'integra-vault-'));

async function seed(root) {
  await fs.writeFile(path.join(root, 'alpha.md'), '# Alpha\n\nbody one\n');
  await fs.writeFile(path.join(root, 'beta.txt'), 'plain text\n');
  await fs.mkdir(path.join(root, 'sub'), { recursive: true });
  await fs.writeFile(path.join(root, 'sub', 'gamma.md'), '# Gamma\n');
  await fs.writeFile(path.join(root, '.hidden.md'), 'hidden\n');
  await fs.mkdir(path.join(root, 'node_modules'), { recursive: true });
  await fs.writeFile(path.join(root, 'node_modules', 'x.md'), 'skip\n');
}

/** Touch a file's mtime forward so an external edit is unmistakable to the guard. */
async function touch(pathLike) {
  const t = new Date(Date.now() + 5000);
  await fs.utimes(pathLike, t, t);
}

test('resolve refuses any path that escapes the vault', async () => {
  const root = await tmpdir();
  const v = new Vault();
  try {
    await v.open(root);
    assert.throws(() => v.resolve('../../etc/passwd'), /escapes the vault/);
    assert.throws(() => v.resolve('/absolute/path'), /escapes the vault/);
    assert.equal(v.resolve('a.md'), path.join(root, 'a.md'));
  } finally {
    await v.close();
  }
});

test('editor operations reject links outside the vault and keep internal links usable', async () => {
  const base = await tmpdir();
  const root = path.join(base, 'vault');
  const outside = path.join(base, 'outside.md');
  await fs.mkdir(root);
  await fs.writeFile(outside, 'Outside stays here');
  await fs.writeFile(path.join(root, 'inside.md'), 'Inside');
  await fs.symlink(outside, path.join(root, 'linked.md'));
  await fs.symlink(base, path.join(root, 'linked-dir'));
  await fs.symlink(path.join(base, 'missing.md'), path.join(root, 'dangling.md'));
  await fs.symlink(path.join(root, 'inside.md'), path.join(root, 'internal.md'));
  const v = new Vault();
  try {
    await v.open(root);
    assert.throws(() => v.resolve('linked.md'), /escapes the vault/);
    assert.throws(() => v.resolve('linked-dir/new.md'), /escapes the vault/);
    assert.throws(() => v.resolve('dangling.md'), /dangling symlink/);
    await assert.rejects(v.read('linked.md'), /escapes the vault/);
    await assert.rejects(v.write('linked.md', 'Changed'), /escapes the vault/);
    await assert.rejects(v.writeForce('linked.md', 'Changed'), /escapes the vault/);
    await assert.rejects(v.create('linked-dir/new.md', 'New'), /escapes the vault/);
    await assert.rejects(v.write('dangling.md', 'New'), /dangling symlink/);
    assert.equal(await fs.readFile(outside, 'utf8'), 'Outside stays here');
    assert.equal((await v.read('internal.md')).content, 'Inside');
    const names = (await v.tree()).map(node => node.name);
    assert.ok(!names.includes('linked.md'));
    assert.ok(!names.includes('linked-dir'));
    assert.ok(!names.includes('dangling.md'));
    assert.ok(names.includes('internal.md'));
  } finally {
    await v.close();
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('tree lists editable files, skips dotfiles and skipped dirs', async () => {
  const root = await tmpdir();
  await seed(root);
  const v = new Vault();
  try {
    await v.open(root);
    const nodes = await v.tree();
    const names = nodes.map((n) => n.name);
    assert.ok(names.includes('alpha.md'));
    assert.ok(names.includes('beta.txt'));
    assert.ok(names.includes('sub'));
    assert.ok(!names.includes('.hidden.md'));
    assert.ok(!names.includes('node_modules'));

    const alpha = nodes.find((n) => n.name === 'alpha.md');
    assert.equal(alpha.editable, true);
    assert.equal(alpha.ext, '.md');

    const sub = nodes.find((n) => n.name === 'sub');
    assert.equal(sub.kind, 'dir');
    assert.equal(sub.children[0].name, 'gamma.md');
  } finally {
    await v.close();
  }
});

test('write returns ok and lands the content', async () => {
  const root = await tmpdir();
  await seed(root);
  const v = new Vault();
  try {
    await v.open(root);
    const result = await v.write('alpha.md', '# Alpha\n\nchanged\n');
    assert.equal(result.ok, true);
    assert.equal(await fs.readFile(path.join(root, 'alpha.md'), 'utf8'), '# Alpha\n\nchanged\n');
  } finally {
    await v.close();
  }
});

test('write refuses a file that changed on disk — conflict, never a clobber', async () => {
  const root = await tmpdir();
  await seed(root);
  const v = new Vault();
  try {
    await v.open(root);
    await v.read('alpha.md'); // snapshot
    await fs.writeFile(path.join(root, 'alpha.md'), '# Alpha\n\nexternal edit\n');
    await touch(path.join(root, 'alpha.md'));

    const result = await v.write('alpha.md', '# Alpha\n\nmy edit\n');
    assert.equal(result.ok, false);
    assert.equal(result.conflict.path, 'alpha.md');
    assert.equal(result.conflict.diskContent, '# Alpha\n\nexternal edit\n');

    // The disk copy is preserved — nothing was silently overwritten.
    assert.equal(await fs.readFile(path.join(root, 'alpha.md'), 'utf8'), '# Alpha\n\nexternal edit\n');
  } finally {
    await v.close();
  }
});

test('writeForce overwrites after a conflict, and only then', async () => {
  const root = await tmpdir();
  await seed(root);
  const v = new Vault();
  try {
    await v.open(root);
    await v.read('alpha.md');
    await fs.writeFile(path.join(root, 'alpha.md'), '# Alpha\n\nexternal edit\n');
    await touch(path.join(root, 'alpha.md'));

    assert.equal((await v.write('alpha.md', 'mine')).ok, false);
    assert.equal((await v.writeForce('alpha.md', 'mine')).ok, true);
    assert.equal(await fs.readFile(path.join(root, 'alpha.md'), 'utf8'), 'mine');
  } finally {
    await v.close();
  }
});

test('create refuses an existing path and makes a new note', async () => {
  const root = await tmpdir();
  await seed(root);
  const v = new Vault();
  try {
    await v.open(root);
    await assert.rejects(() => v.create('alpha.md', 'x'), /already exists/);
    const made = await v.create('new.md', '# New\n');
    assert.equal(made.path, 'new.md');
  } finally {
    await v.close();
  }
});

test('rename moves the file', async () => {
  const root = await tmpdir();
  await seed(root);
  const v = new Vault();
  try {
    await v.open(root);
    await v.read('alpha.md');
    await v.rename('alpha.md', 'renamed.md');
    await assert.rejects(() => fs.access(path.join(root, 'alpha.md')));
    await fs.access(path.join(root, 'renamed.md'));
  } finally {
    await v.close();
  }
});

test('root mutations and hard-linked note overwrites are refused', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-vault-boundary-'));
  const root = path.join(base, 'vault'); await fs.mkdir(root);
  const v = new Vault(); await v.open(root);
  t.after(async () => { await v.close(); await fs.rm(base, { recursive: true, force: true }); });
  await assert.rejects(v.rename('', 'Moved'), /root/);
  await assert.rejects(v.pathFor('.'), /root/);
  await assert.rejects(v.create('script.command', 'fixture'), /text notes/);
  const outside = path.join(base, 'outside.md'); await fs.writeFile(outside, 'CANARY');
  await fs.link(outside, path.join(root, 'hard.md'));
  await assert.rejects(v.write('hard.md', 'changed'), /hard-linked/);
  assert.equal(await fs.readFile(outside, 'utf8'), 'CANARY');
});

test('leaf replacement with a symlink immediately before open cannot overwrite outside bytes', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-vault-leaf-'));
  const root = path.join(base, 'vault'); await fs.mkdir(root);
  const target = path.join(root, 'Note.md'), outside = path.join(base, 'outside.md');
  await fs.writeFile(target, 'Note'); await fs.writeFile(outside, 'CANARY');
  const v = new Vault(); await v.open(root);
  const original = fs.open;
  t.after(async () => { fs.open = original; await v.close(); await fs.rm(base, { recursive: true, force: true }); });
  fs.open = async (file, ...args) => {
    if (file === await fs.realpath(target)) {
      fs.open = original;
      await fs.unlink(target); await fs.symlink(outside, target);
    }
    return original(file, ...args);
  };
  await assert.rejects(v.write('Note.md', 'changed'));
  assert.equal(await fs.readFile(outside, 'utf8'), 'CANARY');
});

test('external content changes are refused even when modification time is preserved', async t => {
  const root = await tmpdir(); const target = path.join(root, 'Note.md');
  await fs.writeFile(target, 'Original');
  const v = new Vault(); await v.open(root);
  t.after(async () => { await v.close(); await fs.rm(root, { recursive: true, force: true }); });
  await v.read('Note.md'); const stat = await fs.stat(target);
  await fs.writeFile(target, 'External'); await fs.utimes(target, stat.atime, stat.mtime);
  const result = await v.write('Note.md', 'Mine');
  assert.equal(result.ok, false); assert.equal(result.conflict.diskContent, 'External');
  assert.equal(await fs.readFile(target, 'utf8'), 'External');
});
test('oversized notes fail before allocation and ordinary internal links remain writable', async t => {
  const root = await tmpdir(), v = new Vault(); await v.open(root);
  t.after(async () => { await v.close(); await fs.rm(root, { recursive: true, force: true }); });
  const handle = await fs.open(path.join(root, 'Large.md'), 'w');
  await handle.truncate(32 * 1024 * 1024 + 1); await handle.close();
  await assert.rejects(v.read('Large.md'), /too large/);
  await fs.writeFile(path.join(root, 'Note.md'), 'Original');
  await fs.symlink(path.join(root, 'Note.md'), path.join(root, 'Alias.md'));
  await v.read('Alias.md'); assert.equal((await v.write('Alias.md', 'Edited')).ok, true);
  assert.equal(await fs.readFile(path.join(root, 'Note.md'), 'utf8'), 'Edited');
});

test('write can create a note in a vault opened through a symlinked path', async (t) => {
  const real = await tmpdir();
  const link = path.join(await tmpdir(), 'vault-link');
  await fs.symlink(real, link);
  const v = new Vault();
  t.after(() => v.close());
  await v.open(link);
  const result = await v.write('new note.md', 'fresh\n');
  assert.equal(result.ok, true);
  assert.equal(await fs.readFile(path.join(real, 'new note.md'), 'utf8'), 'fresh\n');
});
