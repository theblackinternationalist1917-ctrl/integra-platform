'use strict';
const { assertPrivate } = require('./privateFixture');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const keys = require('../src/main/collab/keys');
const g = require('../src/main/collab/grants');
const s = require('../src/main/collab/grantSet');

const creator = keys.newSigningPair();
const vaultId = keys.vaultIdFor(creator.publicKey);
const alice = keys.newSigningPair(), bob = keys.newSigningPair(), mallory = keys.newSigningPair();
const aliceId = keys.deviceFor(alice, vaultId).publicKey.toString('hex');
const bobId = keys.deviceFor(bob, vaultId).publicKey.toString('hex');
const NOW = 1793385000;
const grant = (device, kind, generation, limit = 3) =>
  g.sign(vaultId, device, { kind, limit, notAfter: NOW + 86400, generation }, keys.newSigningPair().secretKey);
const gen = (n, list) => s.signSet(vaultId, n, list, creator.secretKey);

test('a set round-trips and keeps every grant, generation and signature', () => {
  const set = gen(7, [grant(aliceId, 'invite', 7), grant(bobId, 'rotate', 7, 1)]);
  const verified = s.verifySet(set, { vaultId, publicKey: creator.publicKey });
  assert.deepEqual(verified, { v: 1, vault: vaultId, generation: 7, grants: set.grants });
  assert.equal(s.verifySet(set, { vaultId, publicKey: mallory.publicKey }), null, 'only the creator signs a set');
  assert.equal(s.setFingerprint(set), s.setFingerprint(verified), 'the fingerprint is stable across a re-verify');
  assert.notEqual(s.setFingerprint(set), s.setFingerprint(gen(7, [grant(bobId, 'invite', 7)])));
});

test('a set that was edited after signing, or holds a mismatched grant, verifies for nobody', () => {
  const set = gen(7, [grant(aliceId, 'invite', 7)]);
  assert.equal(s.verifySet({ ...set, generation: 8 }, { vaultId, publicKey: creator.publicKey }), null);
  assert.equal(s.verifySet({ ...set, grants: [{ ...set.grants[0], limit: 64 }] }, { vaultId, publicKey: creator.publicKey }), null);
  assert.equal(s.verifySet({ ...set, extra: 1 }, { vaultId, publicKey: creator.publicKey }), null);
  assert.equal(s.verifySet(set, { vaultId: keys.vaultIdFor(mallory.publicKey), publicKey: creator.publicKey }), null);
  // A grant for another vault, or one signed at a generation that has not happened yet, is not part of this set;
  // one signed earlier is: the holder signs once and the creator keeps it in later lists.
  const other = keys.vaultIdFor(mallory.publicKey);
  assert.throws(() => s.signSet(vaultId, 7, [{ ...grant(aliceId, 'invite', 7), vault: other }], creator.secretKey), /Invalid invite grant set/);
  assert.throws(() => s.signSet(vaultId, 7, [grant(aliceId, 'invite', 8)], creator.secretKey), /Invalid invite grant set/);
  assert.equal(s.signSet(vaultId, 7, [grant(aliceId, 'invite', 6)], creator.secretKey).generation, 7);
  assert.throws(() => s.signSet(vaultId, 7, [grant(aliceId, 'invite', 7), grant(aliceId, 'invite', 7)], creator.secretKey), /Invalid invite grant set/, 'one device holds one grant of a kind');
  assert.throws(() => s.signSet(vaultId, 7, [{ ...grant(aliceId, 'invite', 7), kind: 'borrow' }], creator.secretKey), /Invalid invite grant set/, 'an unknown kind never enters a set');
  assert.throws(() => s.signSet(vaultId, 7, [{ ...grant(aliceId, 'invite', 7), limit: 4096 }], creator.secretKey), /Invalid invite grant set/, 'nor a limit past the bound');
  assert.throws(() => s.signSet(vaultId, 7, [{ ...grant(aliceId, 'invite', 7), sig: 'ab' }], creator.secretKey), /Invalid invite grant set/);
  // A relay cannot pad the list: the bound is checked before anything else.
  const many = Array.from({ length: s.MAX_GRANTS + 1 }, (_, i) => ({ ...grant(aliceId, 'invite', 7), device: i.toString(16).padStart(64, '0') }));
  assert.throws(() => s.signSet(vaultId, 7, many, creator.secretKey), /Invalid invite grant set/, 'a set past its grant count is refused');
});

test('an older generation never overrides a newer one, and a new generation replaces, never merges', () => {
  const older = gen(7, [grant(aliceId, 'invite', 7), grant(bobId, 'administer', 7)]);
  const newer = gen(8, [grant(aliceId, 'invite', 8)]);
  assert.equal(s.accept(newer, older), newer, 'a stale set arriving late is ignored');
  assert.equal(s.accept(older, newer).generation, 8, 'and the newer one wins whichever way round');
  assert.equal(s.accept(older, newer).grants.length, 1, 'the list is the creator’s, not a merge');
  assert.equal(s.accept(older, newer).grants.some((x) => x.device === bobId), false, 'a grant dropped by the creator does not survive a relay');
  assert.equal(s.accept(newer, null), newer);
  assert.equal(s.accept(null, newer), newer);
  // "the same generation re-signed is the same list" — asserted by identity, so a tie-break that
  // keeps the standing set (`>`) fails here instead of passing as it once did.
  const resigned = { ...older };
  assert.equal(s.accept(older, resigned), resigned, 'the same generation re-signed is taken as it stands');
  // A same-generation copy that *changes* the list is refused, so a replay cannot undo a removal.
  // Under a `>=` tie-break `accept(narrow, older)` would return `older` and restore bob.
  const narrow = gen(7, [grant(aliceId, 'invite', 7)]);
  assert.equal(narrow.grants.some((x) => x.device === bobId), false, 'bob is removed at generation 7');
  assert.throws(() => s.accept(narrow, older), /Conflicting invite grant sets at generation 7/, 'a replay of an earlier revision cannot restore a removed grant');
  assert.throws(() => s.accept(older, narrow), /Conflicting invite grant sets at generation 7/, 'nor is a same-generation edit applied silently');
  assert.equal(s.accept(older, older), older, 'the identical set is not a conflict');
});

test('a revocation is visible in the roster: the grant is gone, the generation has moved', () => {
  const before = gen(7, [grant(aliceId, 'invite', 7), grant(bobId, 'invite', 7)]);
  const after = gen(8, [grant(bobId, 'invite', 8)]);
  assert.deepEqual(s.revoked(before, after), [{ device: aliceId, kind: 'invite', generation: 7 }]);
  assert.deepEqual(s.revoked(after, before), [], 'the newer list is not the one that lost a grant');
  assert.deepEqual(s.rosterGrants(after, NOW).map((row) => row.device), [bobId]);
  assert.equal(s.rosterGrants(after, NOW)[0].expired, false);
  assert.equal(s.rosterGrants(after, NOW + 86400)[0].expired, true, 'a roster row says when a grant ran out');
  assert.deepEqual(s.rosterGrants(null, NOW), []);
});

test('the private copy beside the secrets loads back, and a tampered file is refused', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-grantset-'));
  try {
    const file = path.join(dir, 'grantSet.json');
    assert.equal(await s.loadSet(file, { vaultId, publicKey: creator.publicKey }), null, 'no set yet is not an error');
    const set = gen(7, [grant(aliceId, 'invite', 7)]);
    await s.saveSet(file, set);
    const stat = await fs.stat(file);
    await assertPrivate(file); // 0600 on POSIX, the owner-only ACL on Windows
    assert.deepEqual(await s.loadSet(file, { vaultId, publicKey: creator.publicKey }), s.verifySet(set, { vaultId, publicKey: creator.publicKey }));
    await fs.writeFile(file, JSON.stringify({ ...set, generation: 99 }), { mode: 0o600 });
    await assert.rejects(() => s.loadSet(file, { vaultId, publicKey: creator.publicKey }), /not signed by the vault creator/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('a set as large as the module allows is storable, not just verifiable', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-grantset-big-'));
  try {
    const file = path.join(dir, 'grantSet.json');
    // 200 grants is a normal vault for this design. Its canonical body fits the body bound while the
    // file — body plus wrapper and signature — did not, so `saveSet` refused a set `verifySet`
    // accepts (and `loadSet` then blamed the file's permissions for its size).
    const list = Array.from({ length: 200 }, (_, i) => grant(i.toString(16).padStart(64, '0'), 'invite', 7));
    const set = gen(7, list);
    const body = Buffer.byteLength(JSON.stringify(set.grants));
    const whole = Buffer.byteLength(JSON.stringify(set));
    assert.ok(body <= s.MAX_SET_BYTES, `the body fits the body bound (${body})`);
    assert.ok(whole > s.MAX_SET_BYTES, `the file is bigger than the body bound (${whole})`);
    assert.ok(whole <= s.MAX_FILE_BYTES, `and fits the file bound (${whole})`);
    await s.saveSet(file, set);
    assert.deepEqual(
      await s.loadSet(file, { vaultId, publicKey: creator.publicKey }),
      s.verifySet(set, { vaultId, publicKey: creator.publicKey }),
      'what verifySet accepts, the private copy can hold and read back',
    );
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
