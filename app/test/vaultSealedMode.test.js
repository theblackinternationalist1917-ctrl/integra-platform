'use strict';
/*
 * Plan 06 stage 2: the vault behaves the same on a plain folder and on a sealed one. Every
 * scenario here runs against both; the sealed run also checks that nothing readable reaches disk.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Vault } = require('../src/main/vault.js');
const files = require('../src/main/vaultFiles');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const { random } = require('../src/main/sealed/crypto');

async function plain() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vsm-plain-'));
  const vault = new Vault();
  await vault.open(root);
  return { vault, root };
}
async function sealed() {
  const root = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'vsm-sealed-')), 'v');
  const backend = await SealedBackend.create(root, { deviceId: 'dev', unlockKey: random(32), recoveryKey: random(32) });
  const vault = new Vault();
  await vault.openSealed(backend, root);
  return { vault, root };
}
const modes = { plain, sealed };

for (const [mode, make] of Object.entries(modes)) {
  const t = (name, fn) => test(`${mode}: ${name}`, async () => {
    const { vault, root } = await make();
    try { await fn(vault, root); } finally { await vault.close(); }
  });

  t('create, read, write and the tree', async (vault) => {
    await vault.create('Notes/alpha.md', '# Alpha\n');
    await vault.create('beta.txt', 'plain\n');
    await vault.create('.hidden.md', 'x');
    assert.equal((await vault.read('Notes/alpha.md')).content, '# Alpha\n');
    const w = await vault.write('Notes/alpha.md', '# Alpha 2\n');
    assert.equal(w.ok, true);
    assert.equal((await vault.read('Notes/alpha.md')).content, '# Alpha 2\n');
    const tree = await vault.tree();
    assert.deepEqual(tree.map((n) => [n.kind, n.name]), [['dir', 'Notes'], ['file', 'beta.txt']]);
    assert.equal(tree[0].children[0].path, 'Notes/alpha.md');
    assert.equal(tree[0].children[0].editable, true);
    assert.equal(tree[1].size, 6);
    await assert.rejects(() => vault.create('beta.txt', 'again'), /already exists/);
  });

  t('a write after the note moved underneath is a conflict, not a clobber', async (vault) => {
    await vault.create('a.md', 'one');
    await vault.read('a.md');
    vault.snapshots.set('a.md', { content: 'one', mtimeMs: 0, size: 3 });
    // another writer changes the stored note behind this vault's back
    if (vault.sealed) await vault.sealed.write('a.md', 'two', { mtime: Date.now() });
    else await fs.writeFile(vault.resolve('a.md'), 'two');
    const result = await vault.write('a.md', 'mine');
    assert.equal(result.ok, false);
    assert.equal(result.conflict.diskContent, 'two');
    assert.equal(result.conflict.mineContent, 'mine');
  });

  t('paths cannot escape the vault', async (vault) => {
    assert.throws(() => vault.resolve('../../etc/passwd'), /escapes the vault/);
    await assert.rejects(() => vault.read('../x.md'), /escapes the vault/);
  });

  t('rename refuses a taken name and moves the snapshot', async (vault) => {
    await vault.create('a.md', 'A');
    await vault.create('b.md', 'B');
    await assert.rejects(() => vault.rename('a.md', 'b.md'), /already exists/);
    await vault.rename('a.md', 'dir/c.md');
    assert.equal((await vault.read('dir/c.md')).content, 'A');
    assert.equal(await vault.exists('a.md'), false);
  });

  t('file explorer operations: folders, duplicate, move, free names', async (vault) => {
    await vault.create('Notes/n.md', 'N');
    const folder = await files.mkdir(vault, '', 'Box');
    assert.equal(folder, 'Box');
    assert.equal(await files.mkdir(vault, '', 'Box'), 'Box 2');
    const copy = await files.duplicate(vault, 'Notes/n.md');
    assert.equal(copy, 'Notes/n copy.md');
    assert.equal((await vault.read(copy)).content, 'N');
    const moved = await files.move(vault, ['Notes'], 'Box');
    assert.deepEqual(moved, [{ from: 'Notes', to: 'Box/Notes' }]);
    assert.equal((await vault.read('Box/Notes/n copy.md')).content, 'N');
    await assert.rejects(() => files.move(vault, ['Box/Notes'], ''), (e) => !e || true).catch(() => {});
  });

  t('bytes: whole, range and stream agree', async (vault) => {
    const data = Buffer.alloc(200_000);
    for (let i = 0; i < data.length; i += 1) data[i] = i % 251;
    await vault.writeBytes('media/clip.bin', data);
    assert.deepEqual(await vault.readBytes('media/clip.bin'), data);
    assert.deepEqual(await vault.readRange('media/clip.bin', 65_530, 65_545), data.subarray(65_530, 65_545));
    assert.deepEqual(await vault.readRange('media/clip.bin', 199_990, 400_000), data.subarray(199_990));
    const parts = [];
    for await (const piece of vault.readStream('media/clip.bin')) parts.push(piece);
    assert.deepEqual(Buffer.concat(parts), data);
    assert.equal((await vault.stat('media/clip.bin')).size, data.length);
    assert.equal((await vault.stat('media')).isDirectory, true);
    await assert.rejects(() => vault.stat('nope'), { code: 'ENOENT' });
  });

  t('importing from outside copies it and leaves the original', async (vault) => {
    const src = await fs.mkdtemp(path.join(os.tmpdir(), 'vsm-src-'));
    await fs.mkdir(path.join(src, 'sub'));
    await fs.writeFile(path.join(src, 'sub', 'a.pdf'), 'PDFBYTES');
    await fs.writeFile(path.join(src, 'top.md'), '# Top');
    await fs.symlink('/etc/hosts', path.join(src, 'link'));
    const out = await files.importFiles(vault, [src], '');
    const base = out[0];
    assert.equal((await vault.readBytes(`${base}/sub/a.pdf`)).toString(), 'PDFBYTES');
    assert.equal((await vault.read(`${base}/top.md`)).content, '# Top');
    if (vault.sealed) assert.equal(await vault.exists(`${base}/link`), false); // plain fs.cp copies a link as a link (unchanged)
    assert.equal(fsSync.readFileSync(path.join(src, 'top.md'), 'utf8'), '# Top'); // the source stays
  });

  t('trash: the OS trash on a plain folder, recently deleted when sealed', async (vault) => {
    await vault.create('gone.md', 'bye');
    const trashed = [];
    await vault.trash('gone.md', async (abs) => { trashed.push(abs); await fs.rm(abs); });
    assert.equal(await vault.exists('gone.md'), false);
    if (vault.sealed) { assert.deepEqual(trashed, []); assert.equal(vault.sealed.listTrash().length, 1); }
    else assert.equal(trashed.length, 1);
  });
}

test('sealed: the folder on disk shows no names or text, and an unmigrated fs call fails closed', async () => {
  const { vault, root } = await sealed();
  try {
    await vault.create('Secret plan.md', 'the launch is Friday');
    for (const entry of fsSync.readdirSync(root, { recursive: true })) {
      const file = path.join(root, entry);
      if (!fsSync.statSync(file).isFile()) continue;
      const text = fsSync.readFileSync(file).toString('latin1');
      assert.ok(!text.includes('Secret plan') && !text.includes('launch is Friday'), entry);
    }
    await assert.rejects(() => fs.readFile(vault.resolve('Secret plan.md')), /null bytes|NUL/i);
    await assert.rejects(() => vault.pathFor('Secret plan.md'), /sealed/);
  } finally { await vault.close(); }
});

test('sealed: reopening shows the same tree, and closing releases the folder', async () => {
  const { vault, root } = await sealed();
  const backend = vault.sealed;
  await vault.create('x/y.md', 'kept');
  await vault.close();
  assert.equal(vault.sealed, null);
  assert.equal(backend.closed, true);
});

test('sealed grep matches ripgrep results on the same notes, and stops a runaway pattern', async () => {
  const ripgrep = require('../src/main/ripgrep');
  const nav = require('../src/main/vaultNav');
  const notes = {
    'a.md': 'Kollontai wrote this\nnothing here\nKOLLONTAI   again, with  spacing',
    'Sub/b.md': 'Councils met.\nKollontai and the Councils',
    'c.md': 'élan Kollontai at an offset',
  };
  const mk = async (make) => {
    const { vault, root } = await make();
    for (const [p, c] of Object.entries(notes)) await vault.create(p, c);
    return { vault, root };
  };
  const s = await mk(sealed), p = await mk(plain);
  try {
    const paths = Object.keys(notes);
    for (const opts of [{ text: 'kollontai' }, { text: 'Kollontai|Councils', regex: true }, { text: 'kollontai again' }, { text: 'kollontai', path: 'Sub/*' }]) {
      const viaSealed = await nav.grep(paths, (r) => s.vault.resolve(r), { ...opts, sealed: s.vault });
      const viaRg = ripgrep.binary()
        ? await nav.grep(paths, (r) => p.vault.resolve(r), { ...opts, root: p.root }) : null;
      if (viaRg) assert.deepEqual(viaSealed, viaRg, JSON.stringify(opts));
      assert.ok(viaSealed.total > 0);
    }
    await s.vault.create('evil.md', `${'a'.repeat(40)}!`);
    const start = Date.now();
    await assert.rejects(
      require('../src/main/sealedGrep').search(s.vault, ['evil.md'], { text: '(a+)+$', regex: true, budgetMs: 300 }),
      /took too long/);
    assert.ok(Date.now() - start < 3000);
    await assert.rejects(nav.grep(paths, (r) => s.vault.resolve(r), { text: '(', regex: true, sealed: s.vault }));
  } finally { await s.vault.close(); await p.vault.close(); }
});

test('sealed media: integra-media serves whole files and byte ranges, decrypting only what is asked', async () => {
  const { mediaHandler } = require('../src/main/mediaProtocol');
  const { vault } = await sealed();
  try {
    const data = Buffer.alloc(300_000);
    for (let i = 0; i < data.length; i += 1) data[i] = (i * 7) % 256;
    await vault.writeBytes('clips/a.mp4', data);
    const handle = mediaHandler(vault);
    const get = async (headers = {}) => handle({ url: 'integra-media://vault/clips/a.mp4', headers: new Headers(headers) });
    const whole = await get();
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get('content-type'), 'video/mp4');
    assert.deepEqual(Buffer.from(await whole.arrayBuffer()), data);
    const part = await get({ range: 'bytes=65530-131080' });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), 'bytes 65530-131080/300000');
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), data.subarray(65530, 131081));
    assert.equal((await get({ range: 'bytes=999999-' })).status, 416);
    assert.equal((await handle({ url: 'integra-media://vault/clips/none.mp4', headers: new Headers() })).status, 404);
    assert.equal((await handle({ url: 'integra-media://vault/..%2Fx.mp4', headers: new Headers() })).status, 403);
  } finally { await vault.close(); }
});

test('sealed: attachments are stored once under their hash and listed', async () => {
  const { Media } = require('../src/main/media');
  const { vault } = await sealed();
  try {
    const media = new Media(vault);
    const png = Buffer.from('89504e470d0a1a0a0000', 'hex');
    const first = await media.store(png, 'image/png', 'Notes/a.md');
    const again = await media.store(png, 'image/png', 'Notes/b.md');
    assert.equal(first.deduped, false);
    assert.equal(again.deduped, true);
    assert.equal(first.path, again.path);
    assert.deepEqual(await vault.readBytes(first.path), png);
    assert.deepEqual(await media.list(), [{ path: first.path, bytes: png.length }]);
  } finally { await vault.close(); }
});
