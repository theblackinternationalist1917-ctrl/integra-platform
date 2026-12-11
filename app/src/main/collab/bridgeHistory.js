'use strict';
/*
 * A document whose shared history is missing on this computer (store.js marks it `lost`: its log
 * deleted or lost while the folder still has the file). It loads as an empty document. Written
 * out, that would empty the note; compared with the folder, the note would look all new — and a
 * lost index would make every file in the folder look new, to be shared again as copies.
 *
 * So the bridge leaves such a file, or for a lost index the whole folder, exactly as it is (said
 * once, in the problems the Share panel shows) until a member sends the history back; the
 * editor edits the file directly meanwhile (collabIpc.js `collab:open`).
 */
function historyMissing(bridge, docId, relPath = '') {
  if (!bridge.store.lost?.has(docId)) return false;
  bridge.held ||= new Set();
  if (!bridge.held.has(docId)) {
    bridge.held.add(docId);
    bridge.onError(new Error(docId === 'index'
      ? 'This computer has lost its copy of the vault’s shared file list; the folder is left as it is until a member sends it'
      : `${relPath}: this computer has lost its copy of the note’s shared history, so the file is kept as it is until a member sends it`));
  }
  return true;
}

module.exports = { historyMissing };
