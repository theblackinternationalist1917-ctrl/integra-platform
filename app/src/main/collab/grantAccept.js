'use strict';
/*
 * Creator-signed grant-set verification, serialization, and acceptance on a live vault.
 * Split from delegation.js so grantIssue.js can publish new grant sets without creating a cycle.
 */
const sets = require('./grantSet');

const verified = (shared, raw) => sets.verifySet(raw, { vaultId: shared.id, publicKey: shared.adminPublicKey });

/** The bytes a peer sends: the stored set exactly as signed, or null when the vault delegates nothing. */
function payload(shared) {
  return shared.grantSet ? Buffer.from(JSON.stringify(shared.grantSet)) : null;
}

/** Take `raw` when it is a creator-signed generation newer than the one held. True when the held set changed. */
function accept(shared, raw) {
  const run = async () => {
    const incoming = verified(shared, raw);
    if (!incoming) throw new Error('That list of invitations was not signed by this vault’s creator');
    const current = shared.grantSet ? verified(shared, shared.grantSet) : null;
    const winner = sets.accept(current, incoming); // throws for two different lists at one generation
    if (current && winner.generation === current.generation) return false;
    const stored = { v: 1, vault: winner.vault, generation: winner.generation, grants: winner.grants, sig: raw.sig };
    await sets.saveSet(sets.setFile(shared.dataDir, shared.id), stored);
    const dropped = sets.revoked(current, winner);
    shared.grantSet = stored;
    shared.roster.setGrantSet(stored);
    shared.retryAnnounce();
    const bytes = payload(shared);
    for (const peer of shared.peers) if (peer.authed && peer.grantsVersion === 1) peer.sendGrant('GRANT_SET', {}, bytes);
    shared.emit('grants', { generation: winner.generation, dropped });
    return true;
  };
  shared.grantChain = (shared.grantChain || Promise.resolve()).then(run, run);
  return shared.grantChain;
}

module.exports = { verified, payload, accept };
