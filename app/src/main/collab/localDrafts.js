'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { writePrivateJson, readPrivateJson } = require('./privateFile');
const { signState, verifyState, MAX_STATE_BYTES } = require('./signedState');
const { checkCredential } = require('./admission');
const { writeRecovery } = require('./recoveryWrite');
const Y = require('yjs');
const LIMIT = 64 * 1024 * 1024;
const NAME = /^[0-9a-f-]{36}\.pending\.json$/;
const folder = shared => path.join(shared.dataDir, shared.id, 'rejected-edits');

function draftRecord(scope, text, update) {
  if (!(update instanceof Uint8Array) || update.byteLength > MAX_STATE_BYTES) throw new Error('Invalid pending editor update');
  const payload = Buffer.from(update);
  Y.decodeUpdate(payload);
  const header = signState({ vaultId: scope.shared.id, policyHash: scope.policyHash, docId: scope.docId,
    snapshot: true, device: scope.device, credential: scope.credential }, payload);
  return { path: scope.path, text, header, payload: payload.toString('base64') };
}
/** Sealed under the Everyone scope key once the vault has one (the draft holds the note's words and its path). */
async function saveDraft(scope, record) {
  const sealer = scope.shared.store?.sealer, id = `draft:${scope.recoveryId}`;
  await writePrivateJson(path.join(folder(scope.shared), `${scope.recoveryId}.pending.json`), sealer?.active() ? sealer.sealValue(id, record) : record, LIMIT);
}

/** Only same-policy, still-authorized drafts are replayed. Old generations remain
 * private recovery copies; they are never silently promoted across a permission cut. */
async function replayDrafts(shared, docId = null) {
  if (!shared.permissions.ready || shared.permissions.busy) return;
  const dir = folder(shared);
  const names = await fs.readdir(dir).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  shared.recoveryProblem = null;
  for (const name of names.filter(name => NAME.test(name))) {
    try {
      const stored = await readPrivateJson(path.join(dir, name), 'pending editor update', LIMIT);
      const record = shared.store?.sealer ? shared.store.sealer.openValue(`draft:${name.slice(0, -'.pending.json'.length)}`, stored) : stored;
      if (!record) continue; // sealed and this computer cannot open it now (locked): it stays on disk for later
      if (docId && record.header?.doc !== docId) continue;
      if (typeof record.text !== 'string' || Buffer.byteLength(record.text) > 8 * 1024 * 1024
        || typeof record.path !== 'string' || record.path.length > 1024 || typeof record.payload !== 'string') throw new Error('Invalid pending editor recovery');
      const bytes = Buffer.from(record.payload, 'base64'), h = record.header;
      if (h?.author !== shared.device.publicKey.toString('hex')) continue;
      verifyState(h, bytes, { vaultId: shared.id, policyHash: h.policy, adminPublicKey: shared.adminPublicKey,
        admit: (device, credential) => checkCredential(credential, { vaultId: shared.id, adminPublicKey: shared.adminPublicKey, device, grantSet: shared.grantSet, vouch: shared.vouch }), canWrite: () => true });
      const id = name.slice(0, -'.pending.json'.length);
      await writeRecovery(shared, record.path, record.text, 'Unsent editor edit — local recovery copy', id);
      if (h.policy !== shared.permissions.hash || !shared.permissions.canWrite(h.doc)
        || shared.docs.entry(h.doc)?.kind !== 'text' || shared.docs.entry(h.doc)?.deleted) continue;
      // A draft in a folder area goes out sealed, like any other edit there.
      const wire = shared.runtime.wire(h.doc, bytes), signed = wire.equals(bytes) ? h : shared.runtime.sign(h.doc, wire, true);
      if (await shared.applyState(signed, wire, null, 'editor-recovery')) {
        const doc = await shared.docs.text(h.doc);
        if (!doc.store.pendingStructs && !doc.store.pendingDs) await fs.rm(path.join(dir, name), { force: true });
      }
    } catch (error) {
      shared.recoveryProblem = `A pending editor update needs recovery: ${error.message}`;
      shared.emit('problem', new Error(shared.recoveryProblem));
    }
  }
}
module.exports = { draftRecord, saveDraft, replayDrafts };
