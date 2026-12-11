'use strict';
/* Plan 00 §6: the package container round-trips plain and sealed, and refuses hostile packages. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Zip, ZipDeflate } = require('fflate');
const { writePackage, readPackage } = require('../src/main/packages/container');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const entry = (p, text) => { const b = Buffer.from(text); return { path: p, size: b.length, sha256: sha(b), read: () => b }; };
const dir = async (t) => { const d = await fs.mkdtemp(path.join(os.tmpdir(), 'pkg-')); t.after(() => fs.rm(d, { recursive: true, force: true })); return d; };

async function readAll(file, opts = {}) {
  const got = {};
  const manifest = await readPackage(file, { ...opts, onEntry: ({ path: p }, bytes) => { got[p] = bytes.toString(); } });
  return { manifest, got };
}

test('round-trips a package, plain and sealed with a passphrase', async (t) => {
  const d = await dir(t);
  const big = 'x'.repeat(200 * 1024);
  for (const secret of [null, { passphrase: 'correct horse' }]) {
    const file = path.join(d, `${secret ? 's' : 'p'}.integravault`);
    await writePackage(file, { kind: 'vault', title: 'Mine' }, [entry('Notes/A.md', 'alpha'), entry('Big.md', big)], secret);
    const { manifest, got } = await readAll(file, { expectKind: 'vault', secret });
    assert.equal(manifest.title, 'Mine');
    assert.deepEqual(got, { 'Notes/A.md': 'alpha', 'Big.md': big });
    if (secret) assert.ok(!(await fs.readFile(file)).includes(Buffer.from('alpha')), 'sealed bytes hold plain text');
  }
});

test('a sealed package needs its secret, and refuses a wrong one', async (t) => {
  const d = await dir(t);
  const file = path.join(d, 's.integravault');
  await writePackage(file, { kind: 'vault', title: 'S' }, [entry('A.md', 'a')], { passphrase: 'right' });
  await assert.rejects(readAll(file), { code: 'needs-secret' });
  await assert.rejects(readAll(file, { secret: { passphrase: 'wrong' } }), /Wrong passphrase/);
});

test('a truncated sealed package fails instead of yielding part of it', async (t) => {
  const d = await dir(t);
  const file = path.join(d, 's.integravault');
  await writePackage(file, { kind: 'vault', title: 'S' }, [entry('A.md', 'a'.repeat(300 * 1024))], { passphrase: 'p' });
  const bytes = await fs.readFile(file);
  await fs.writeFile(file, bytes.subarray(0, bytes.length - 70000));
  await assert.rejects(readAll(file, { secret: { passphrase: 'p' } }));
});

function rawZip(files) {
  const chunks = [];
  const zip = new Zip((err, c) => { if (!err) chunks.push(Buffer.from(c)); });
  for (const [name, text] of files) { const e = new ZipDeflate(name); zip.add(e); e.push(Buffer.from(text), true); }
  zip.end();
  return Buffer.concat(chunks);
}
const manifestOf = (entries, extra = {}) => JSON.stringify({ format: 'integra-package', version: 1, kind: 'vault', title: 'x', minReader: 1, entries, ...extra });

test('refuses hostile packages', async (t) => {
  const d = await dir(t);
  const cases = {
    'no manifest first': [['A.md', 'a'], ['manifest.json', manifestOf([{ path: 'A.md', size: 1, sha256: sha('a') }])]],
    'unlisted entry': [['manifest.json', manifestOf([])], ['Extra.md', 'x']],
    'path traversal': [['manifest.json', manifestOf([{ path: '../evil.md', size: 1, sha256: sha('a') }])], ['../evil.md', 'a']],
    'hash mismatch': [['manifest.json', manifestOf([{ path: 'A.md', size: 1, sha256: sha('b') }])], ['A.md', 'a']],
    'newer reader': [['manifest.json', manifestOf([], { minReader: 99 })]],
    'missing listed file': [['manifest.json', manifestOf([{ path: 'A.md', size: 1, sha256: sha('a') }])]],
    'wrong kind': [['manifest.json', manifestOf([], { kind: 'atlas' })]],
  };
  for (const [name, files] of Object.entries(cases)) {
    const file = path.join(d, `${name}.integravault`);
    await fs.writeFile(file, rawZip(files));
    await assert.rejects(readAll(file, { expectKind: 'vault' }), { code: 'package' }, name);
  }
});
