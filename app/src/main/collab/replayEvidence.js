'use strict';
// Receipt evidence is private, persisted only after admission and permission checks.
// Replaying it closes the crash window between saving a signed receipt and appending
// its CRDT log. Past accepted authors may since have been removed from the roster.
const Y = require('yjs');
const { verifyState } = require('./signedState');
const { checkCredential } = require('./admission');
const { validateIndex } = require('./indexPermissions');
const { transportFor } = require('./areaTransport');
const { relayOnly } = require('./sealedServing');

async function replayEvidence(shared, docs, evidence, current) {
  const p = shared.permissions, locked = p.conflicted || [...p.heads.values()].some(head => head.locked);
  const options = { vaultId: shared.id, policyHash: p.hash, adminPublicKey: shared.adminPublicKey,
    admit: (device, cred) => checkCredential(cred, { vaultId: shared.id, adminPublicKey: shared.adminPublicKey, device, grantSet: shared.grantSet, vouch: shared.vouch }),
    canWrite: (id, author) => id === 'index' || (!locked && (!p.readOnly.has(id) || p.isAdmin(author))) };
  const ids = ['index', ...[...evidence.docs.keys()].filter(id => id !== 'index')];
  for (const id of ids) {
    if (id !== 'index' && (!docs.entry(id) || docs.entry(id).deleted || relayOnly(shared, id))) continue; // locked: ciphertext stays as evidence
    const doc = id === 'index' ? docs.index : await docs.text(id); current();
    const records = evidence.records(id, p.hash);
    // Each receipt is verified on its own — its signature is what proves the payload is the state
    // that was admitted. The index itself is validated once afterwards, on the state the vault is
    // about to adopt (below).
    let sinceYield = 0;
    for (const { header, payload } of records) {
      verifyState(header, payload, options);
      const opened = id === 'index' ? { plain: payload } : transportFor(shared).open(id, payload);
      if (opened.plain) Y.applyUpdate(doc, opened.plain, 'store'); // ciphertext this device cannot open waits as evidence
      // A long replay is thousands of synchronous steps: let the window draw between them.
      if (++sinceYield >= 250) { sinceYield = 0; await new Promise((resolve) => setImmediate(resolve)); current(); }
    }
    if (records.length && id === 'index') {
      // Validating every intermediate state meant re-encoding and re-cloning the whole index per
      // record — 21 ms each, so a vault with thousands of receipts froze its own window for
      // minutes and looked hung. The adopted state is what has to be valid, so it is checked once.
      // historical: these states were admitted as they arrived, so the roster as it stands today
      // must not re-litigate who was allowed to pin, group, or delete back then.
      validateIndex({ id: shared.id, adminPublicKey: shared.adminPublicKey, roster: shared.roster, docs, permissions: p },
        Y.encodeStateAsUpdate(doc), { author: null, locked, historical: true });
    }
    if (Y.encodeStateAsUpdate(doc).length > docs.store.docLimit) throw new Error('Saved shared state exceeds the document limit');
    // Delta receipts alone do not prove missing history is complete. Require the
    // expected state or an authenticated full snapshot before releasing the disk bridge.
    if (records.length) { docs.store.restore(id, doc, records.some(({ header }) => header.snapshot)); await docs.store.compact(id, doc); current(); }
  }
}

module.exports = { replayEvidence };
