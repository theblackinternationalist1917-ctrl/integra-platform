'use strict';
const crypto = require('node:crypto');
const { recover } = require('./collab/permissionGeneration');
const { serialQueue } = require('./collab/privateFile');
const { draftRecord, saveDraft } = require('./collab/localDrafts');

/** Keep recovery scoped to actual recently opened notes, never a renderer-supplied path. */
function registerRecoveryIpc({ ipcMain, service, maxBytes }) {
  const recent = new Map();
  let reservedBytes = 0;
  const rememberOpen = opened => {
    if (!opened || recent.has(opened.requestId)) return;
    const shared = service.live(opened.id);
    if (!shared) return;
    recent.set(opened.requestId, { ...opened, shared: { id: shared.id, dataDir: shared.dataDir }, device: shared.device, credential: shared.credential, root: shared.root, saved: new Map(), serial: serialQueue(), recoveryId: crypto.randomUUID(), size: 0 });
    while (recent.size > 32) recent.delete(recent.keys().next().value);
  };
  ipcMain.handle('collab:recover', async (_event, docId, text, requestId, policyHash, update) => {
    const scope = recent.get(requestId);
    if (!scope || !scope.writable || scope.docId !== docId || scope.policyHash !== policyHash) throw new Error('That note was not recently open for writing');
    if (typeof text !== 'string' || text.length > maxBytes || Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('Invalid editor recovery text');
    const pending = update === undefined ? null : draftRecord(scope, text, update);
    return scope.serial(async () => {
      const hash = crypto.createHash('sha256').update(text).update(pending?.payload || '').digest('hex');
      if (scope.saved.has(hash)) return scope.saved.get(hash);
      const size = Buffer.byteLength(text, 'utf8') + (pending ? Buffer.byteLength(JSON.stringify(pending)) : 0), growth = size - scope.size;
      if (reservedBytes + growth > 64 * 1024 * 1024) throw new Error('Private editor recovery storage limit reached; copy your unsaved text');
      reservedBytes += growth;
      try {
        if (pending) await saveDraft(scope, pending);
        await recover(scope.shared, scope.path, text, 'Unsent editor edit — local recovery copy', scope.recoveryId);
        scope.size = size; scope.saved.clear(); scope.saved.set(hash, { saved: true });
        return { saved: true };
      } catch (error) { reservedBytes -= growth; throw error; }
    });
  });
  return rememberOpen;
}

module.exports = { registerRecoveryIpc };
