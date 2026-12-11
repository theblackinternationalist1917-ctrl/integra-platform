'use strict';
const path = require('node:path');
const { pathKey } = require('./paths');
const { relocate } = require('./layoutMoves');
const { placeFolders } = require('./bridgeFolders');
/** Permission checkpoints use the same recoverable placement as the live bridge,
 * including the old generation's identity/path agreement. */
async function materializeLayout(shared, docs, store, previous, disk, guard, problems = new Map(), heldDirectories = []) {
  const onDisk = new Map();
  for (const source of [previous?.store, store]) {
    for (const [id, record] of Object.entries(source?.manifest.synced || {})) {
      if (!record?.path) continue;
      onDisk.set(id, record.path);
    }
  }
  const rename = async (from, to, files) => {
    guard(); await shared.vault.rename(from, to, { guard }); guard();
    const file = files.get(from);
    if (file) { files.delete(from); files.set(to, { ...file, path: to }); }
    for (const [id, rel] of onDisk) if (rel === from) {
      onDisk.set(id, to);
      const record = store.synced(id) || previous?.store.synced(id); if (record) store.setSynced(id, { ...record, path: to });
    }
  };
  const context = { vault: shared.vault, localDir: path.join(shared.dataDir, shared.id), docs, store, onDisk, guard, rename };
  require('./directorySpelling').holdDirectoryFiles(heldDirectories, docs, onDisk, problems);
  await relocate(context, disk, problems);
  await placeFolders(context, problems);
  return problems;
}
module.exports = { materializeLayout };
