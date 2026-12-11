'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { commonsApprovals, verifyApproval } = require('../src/main/commonsApprovals');
const { writePrivateJson } = require('../src/main/collab/privateFile');
const { generateIdentity, signEnvelope } = require('../src/kernel/mesh/crypto');

const maintainers = Array.from({ length: 3 }, () => generateIdentity());
const keys = maintainers.map(identity => identity.publicKey);
const hash = 'a'.repeat(64);
const initial = { type: 'integra.commons.approval.v1', version: 1, expiresAt: 100, approved: [hash], revoked: [] };
const signed = (payload, indices = [0, 1]) => ({ attestations: indices.map(index => {
  const { secretKey, publicKey } = maintainers[index];
  return signEnvelope(payload, secretKey, publicKey);
}) });

test('approval binds distinct trusted signers to the same current snapshot', () => {
  assert.deepEqual(verifyApproval(signed(initial), keys, 99), initial);
  assert.throws(() => verifyApproval(signed(initial, [0, 0]), keys, 99), /distinct/);
  assert.throws(() => verifyApproval(signed(initial), keys, 100), /expired/);
  const mutated = signed(initial);
  mutated.attestations[0].approved = ['b'.repeat(64)];
  assert.throws(() => verifyApproval(mutated, keys, 99), /signature/);
});

test('accepted revocations persist offline and reject rollback after restart', async t => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'integra-commons-approval-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await writePrivateJson(join(dir, 'commons-maintainers.json'), { keys });
  const incoming = join(dir, 'commons-approvals.json');
  const write = payload => writePrivateJson(incoming, signed(payload));
  await write(initial);
  assert.deepEqual(await commonsApprovals(dir, () => 99)(), initial);
  const revoked = { ...initial, version: 2, expiresAt: 200, approved: [], revoked: [hash] };
  await write(revoked);
  assert.deepEqual(await commonsApprovals(dir, () => 101)(), revoked);
  await write({ ...initial, expiresAt: 300 });
  await assert.rejects(commonsApprovals(dir, () => 102)(), /rollback/);
  await write({ ...initial, version: 3, expiresAt: 300 });
  await assert.rejects(commonsApprovals(dir, () => 102)(), /rollback/);
  await fs.unlink(incoming);
  assert.deepEqual(await commonsApprovals(dir, () => 201)(), revoked);
});

test('mirror approvals use local trust and supersede an older operator snapshot', async t => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'integra-mirror-approval-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const refresh = commonsApprovals(dir, () => 99);
  await assert.rejects(refresh.acceptMirror({ ...signed(initial), keys }), /maintainer keys/);
  await writePrivateJson(join(dir, 'commons-maintainers.json'), { keys });
  await writePrivateJson(join(dir, 'commons-approvals.json'), signed(initial));
  assert.deepEqual(await refresh(), initial);
  const revoked = { ...initial, version: 2, approved: [], revoked: [hash] };
  await refresh.acceptMirror(signed(revoked));
  const restarted = commonsApprovals(dir, () => 101);
  assert.deepEqual(await restarted(), revoked);
  await assert.rejects(restarted.acceptMirror(signed(initial)), /rollback/);
  assert.deepEqual(await restarted(), revoked);
});
