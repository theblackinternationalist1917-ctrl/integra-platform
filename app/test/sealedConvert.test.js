'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { KeyService } = require('../src/main/sealed/keyService');
const { convertFolder, inspectFolder, interrupted, originalsBeside, settleOriginals } = require('../src/main/sealed/convert');

const KDF = { opslimit: 1, memlimit: 8 * 1024 * 1024 };
const keychain = () => { const items = new Map(); let n = 0; return { encrypt: async v => { const id = `kc${n++}`; items.set(id, v); return id; }, decrypt: async id => items.get(id) }; };

async function fixture(t, files = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'convert-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const service = await KeyService.create({ dir: path.join(base, 'app'), protection: keychain(), kdf: KDF });
  await service.setup({});
  const source = path.join(base, 'Notes');
  for (const [rel, body] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(source, rel)), { recursive: true });
    await fs.writeFile(path.join(source, rel), body);
  }
  await fs.mkdir(source, { recursive: true });
  return { base, source, service };
}
const FILES = { 'Welcome.md': '# hello', 'Deep/er/Note.md': 'secret text', 'Deep/pic.bin': Buffer.alloc(200_000, 7), 'README.txt': 'my own readme' };
const tree = async (dir, rel = '') => (await Promise.all((await fs.readdir(path.join(dir, rel), { withFileTypes: true })).map(async e => (e.isDirectory() ? tree(dir, `${rel}${e.name}/`) : [`${rel}${e.name}`])))).flat().sort();

test('every file is sealed, verified and its original moved beside the vault', async t => {
  const { source, service } = await fixture(t, FILES);
  const seen = [];
  const result = await convertFolder(source, { service, onProgress: p => seen.push(p.current) });
  assert.equal(result.status, 'done');
  assert.equal(result.converted, 4);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual((await fs.readdir(source)).sort(), ['README.txt', 'integra-vault.json', 'journal', 'objects']);
  assert.equal(await fs.stat(`${source} (encrypting)`).then(() => true, () => false), false);
  assert.deepEqual(await tree(result.originals), Object.keys(FILES).sort());
  assert.equal((await fs.readFile(path.join(result.originals, 'Deep/er/Note.md'))).toString(), 'secret text');
  const vault = await service.openVault(source);
  assert.equal((await vault.read('Deep/er/Note.md')).toString(), 'secret text');
  assert.equal((await vault.read('README.txt')).toString(), 'my own readme');
  assert.deepEqual(vault.list().map(f => f.path), ['Deep/er/Note.md', 'Deep/pic.bin', 'README.txt', 'Welcome.md']);
  await vault.close();
  assert.ok(seen.includes('Welcome.md'));
  assert.equal(await originalsBeside(source), result.originals);
});

test('links and unreadable files stay in place with a reason, and the rest still converts', async t => {
  const { source, service } = await fixture(t, FILES);
  await fs.symlink('/etc/hosts', path.join(source, 'Outside link'));
  await fs.writeFile(path.join(source, 'Locked.md'), 'no access');
  await fs.chmod(path.join(source, 'Locked.md'), 0o000);
  const result = await convertFolder(source, { service });
  await fs.chmod(path.join(source, 'Locked.md'), 0o600).catch(() => {});
  assert.equal(result.status, 'done');
  const reasons = Object.fromEntries(result.skipped.map(s => [s.path, s.reason]));
  assert.equal(reasons['Outside link'], 'link');
  if (process.getuid?.() !== 0 && process.platform !== 'win32') assert.equal(reasons['Locked.md'], 'permission');
  assert.ok((await fs.readdir(source)).includes('Outside link'));
  // Windows has no unreadable mode 000, so the file converts like any other there.
  if (process.platform !== 'win32') assert.equal((await fs.readFile(path.join(source, 'Locked.md'), 'utf8')), 'no access');
});

test('a paused run resumes, and no file is missing or duplicated', async t => {
  const { source, service } = await fixture(t, FILES);
  const stop = new AbortController();
  const first = await convertFolder(source, { service, signal: stop.signal, onProgress: p => { if (p.done === 2) stop.abort(); } });
  assert.equal(first.status, 'paused');
  assert.ok(await interrupted(source));
  assert.ok(first.converted > 0 && first.converted < 4);
  const second = await convertFolder(source, { service });
  assert.equal(second.status, 'done');
  assert.equal(await interrupted(source), null);
  const vault = await service.openVault(source);
  assert.deepEqual(vault.list().map(f => f.path), ['Deep/er/Note.md', 'Deep/pic.bin', 'README.txt', 'Welcome.md']);
  await vault.close();
  assert.deepEqual(await tree(second.originals), Object.keys(FILES).sort());
});

test('a crash after sealing but before the move is picked up: verified again, then moved once', async t => {
  const { source, service } = await fixture(t, { 'A.md': 'alpha', 'B.md': 'beta' });
  const staging = `${source} (encrypting)`;
  const originals = `${source} (unencrypted originals)`;
  await fs.mkdir(staging);
  await fs.writeFile(path.join(staging, 'integra-convert.json'), JSON.stringify({ version: 1, originals }));
  const backend = await service.createVault(staging);
  await backend.write('A.md', 'alpha'); // sealed, original not moved
  await backend.close();
  const result = await convertFolder(source, { service });
  assert.equal(result.status, 'done');
  assert.deepEqual(await tree(originals), ['A.md', 'B.md']);
  const vault = await service.openVault(source);
  assert.deepEqual(vault.list().map(f => f.path), ['A.md', 'B.md']);
  await vault.close();
});

test('a skipped file named like a vault part blocks the last step and loses nothing', async t => {
  const { source, service } = await fixture(t, { 'A.md': 'alpha' });
  await fs.symlink('/etc', path.join(source, 'objects'));
  const result = await convertFolder(source, { service });
  assert.equal(result.status, 'blocked');
  assert.equal(result.stagedAt, `${source} (encrypting)`);
  assert.ok(await interrupted(source));
  assert.deepEqual(await tree(result.originals), ['A.md']);
  const vault = await service.openVault(result.stagedAt);
  assert.equal((await vault.read('A.md')).toString(), 'alpha');
  await vault.close();
});

test('inspect counts files and bytes and lists what will stay; settling the originals only trashes on request', async t => {
  const { source, service } = await fixture(t, FILES);
  await fs.symlink('/etc/hosts', path.join(source, 'x'));
  const info = await inspectFolder(source);
  assert.equal(info.files, 4);
  assert.equal(info.bytes, 7 + 11 + 200_000 + 13);
  assert.deepEqual(info.skipped, [{ path: 'x', reason: 'link' }]);
  const { originals } = await convertFolder(source, { service });
  const trashed = [];
  assert.deepEqual(await settleOriginals(source, 'keep', async p => trashed.push(p)), { folder: originals, trashed: false });
  assert.deepEqual(trashed, []);
  await assert.rejects(settleOriginals(source, 'whatever', async () => {}));
  assert.equal((await settleOriginals(source, 'trash', async p => trashed.push(p))).trashed, true);
  assert.deepEqual(trashed, [originals]);
});

test('a file that changes while it is being sealed is left where it is', async t => {
  const { source, service } = await fixture(t, { 'A.md': 'alpha', 'B.md': 'beta' });
  const racing = { openVault: d => service.openVault(d), createVault: async d => {
    const backend = await service.createVault(d);
    const write = backend.write.bind(backend);
    backend.write = async (p, src, o) => { const out = await write(p, src, o); if (p === 'A.md') await fs.appendFile(path.join(source, 'A.md'), ' edited'); return out; };
    return backend;
  } };
  const result = await convertFolder(source, { service: racing });
  assert.equal(result.status, 'retry');
  assert.deepEqual(result.skipped, [{ path: 'A.md', reason: 'changed' }]);
  assert.equal(await fs.readFile(path.join(source, 'A.md'), 'utf8'), 'alpha edited');
  assert.deepEqual(await tree(result.originals), ['B.md']);
  const again = await convertFolder(source, { service });
  assert.equal(again.status, 'done');
  assert.deepEqual(again.skipped, []);
  assert.deepEqual(await tree(again.originals), ['A.md', 'B.md']);
  const vault = await service.openVault(source);
  assert.equal((await vault.read('A.md')).toString(), 'alpha edited');
  await vault.close();
  await assert.rejects(convertFolder(source, { service }), { code: 'sealed' });
});
