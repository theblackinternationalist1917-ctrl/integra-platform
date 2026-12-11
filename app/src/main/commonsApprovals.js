'use strict';

const { join } = require('node:path');
const { canonicalJson, verifyEnvelope } = require('../kernel/mesh/crypto');
const { readPrivateJson, writePrivateJson } = require('./collab/privateFile');
const type = 'integra.commons.approval.v1';
const digest = /^[0-9a-f]{64}$/;

function digestList(list) {
  return Array.isArray(list) && list.length <= 2048
    && list.every(item => typeof item === 'string' && digest.test(item))
    && new Set(list).size === list.length;
}

function verifyApproval({ attestations }, keys, now) {
  if (!digestList(keys) || keys.length !== 3) throw new Error('Commons needs three distinct maintainer keys');
  if (!Array.isArray(attestations) || attestations.length < 2 || attestations.length > 3) {
    throw new Error('Commons approval requires two maintainer signatures');
  }
  const signers = new Set();
  let snapshot;
  for (const envelope of attestations) {
    if (!envelope || !keys.includes(envelope.signer) || !verifyEnvelope(envelope)) {
      throw new Error('Invalid Commons maintainer signature');
    }
    const { signer, signature, ...payload } = envelope;
    if (snapshot && canonicalJson(payload) !== canonicalJson(snapshot)) throw new Error('Commons maintainers signed different snapshots');
    snapshot = payload;
    signers.add(signer);
  }
  if (signers.size < 2) throw new Error('Commons approval requires two distinct maintainers');
  if (Object.keys(snapshot).length !== 5 || snapshot.type !== type
      || !Number.isSafeInteger(snapshot.version) || snapshot.version < 1
      || !Number.isSafeInteger(snapshot.expiresAt) || snapshot.expiresAt <= now
      || !digestList(snapshot.approved) || !digestList(snapshot.revoked)
      || snapshot.approved.some(hash => snapshot.revoked.includes(hash))) {
    throw new Error('Invalid or expired Commons approval snapshot');
  }
  return snapshot;
}

function commonsApprovals(directory, now = Date.now) {
  const acceptedFile = join(directory, 'commons-accepted.json');
  return async function refresh() {
    const previous = (await readPrivateJson(acceptedFile)).snapshot;
    const incoming = await readPrivateJson(join(directory, 'commons-approvals.json'));
    if (!Object.hasOwn(incoming, 'attestations')) return previous;
    const { keys } = await readPrivateJson(join(directory, 'commons-maintainers.json'));
    // Existing installations can operate offline under the last accepted policy.
    const next = verifyApproval(incoming, keys, -Infinity);
    if (previous && canonicalJson(next) === canonicalJson(previous)) return previous;
    if (previous && (next.version <= previous.version || previous.revoked.some(hash => !next.revoked.includes(hash)))) {
      throw new Error('Commons approval rollback');
    }
    if (next.expiresAt <= now()) throw new Error('Invalid or expired Commons approval snapshot');
    await writePrivateJson(acceptedFile, { snapshot: next, attestations: incoming.attestations });
    return next;
  };
}

module.exports = { commonsApprovals, verifyApproval };
