'use strict';
/*
 * Test vectors for docs/ENCRYPTED_VAULT_FORMAT.md. A vault made with fixed keys and a fixed random
 * stream must come out byte for byte the same in every future build, and open with the standalone
 * tool. If this fails after a change, the on-disk format changed: that needs a new format version,
 * not a new fixture. (UPDATE_VECTORS=1 rewrites the fixture, for the very first time only.)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { SealedBackend } = require('../src/main/sealed/sealedBackend');
const { setRandom } = require('../src/main/sealed/crypto');

const FIXTURE = path.join(__dirname, 'fixtures', 'sealedVectors.json');
const UNLOCK = Buffer.alloc(32, 1); const RECOVERY = Buffer.alloc(32, 2);
const TIME = 1700000000000;
const walk = (d, base = d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name), base) : [path.relative(base, path.join(d, e.name)).split(path.sep).join('/')]));

async function make() {
  let counter = 0;
  setRandom((buffer) => { let off = 0; while (off < buffer.length) { const block = crypto.createHash('sha256').update(`integra test stream ${counter++}`).digest(); block.copy(buffer, off); off += 32; } });
  try {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sealed-v-')), 'vault');
    const now = () => TIME;
    const b = await SealedBackend.create(dir, { deviceId: 'dev-a', unlockKey: UNLOCK, recoveryKey: RECOVERY, now });
    await b.write('Hello.md', 'Hello, sealed world.\n', { mtime: TIME });
    await b.write('Papers/two chunks.bin', Buffer.alloc(65537, 7), { mtime: TIME });
    await b.close();
    fs.rmSync(path.join(dir, 'integra-vault.lock'), { force: true });
    return dir;
  } finally { setRandom(null); }
}

test('a vault made from fixed keys and a fixed random stream matches the recorded vector', async () => {
  const dir = await make();
  const files = Object.fromEntries(walk(dir).sort().map((f) => [f, fs.readFileSync(path.join(dir, f)).toString('base64')]));
  if (process.env.UPDATE_VECTORS) fs.writeFileSync(FIXTURE, `${JSON.stringify({ unlockKey: UNLOCK.toString('hex'), recoveryKey: RECOVERY.toString('hex'), files }, null, 1)}\n`);
  const recorded = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  assert.deepEqual(files, recorded.files);
});

test('the recorded vector opens in the app and with the standalone tool', async () => {
  const recorded = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sealed-v2-')), 'vault');
  for (const [f, data] of Object.entries(recorded.files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), Buffer.from(data, 'base64')); }
  const b = await SealedBackend.open(dir, { deviceId: 'dev-a', unlockKey: Buffer.from(recorded.unlockKey, 'hex') });
  assert.equal((await b.read('Hello.md')).toString(), 'Hello, sealed world.\n');
  assert.deepEqual(await b.read('Papers/two chunks.bin'), Buffer.alloc(65537, 7));
  await b.close();
  const out = path.join(path.dirname(dir), 'out');
  const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'integra-unseal', 'unseal.js'), dir, out, '--key', recorded.recoveryKey], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(fs.readFileSync(path.join(out, 'Hello.md'), 'utf8'), 'Hello, sealed world.\n');
});
