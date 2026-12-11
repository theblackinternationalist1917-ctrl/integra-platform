'use strict';
/*
 * Media files (PDFs, images, audio, video) between the folder and the index. A file is synced
 * whole: the index names a version by its hash, and a member's version replaces the one here.
 *
 * Replacing is safe only for a version this computer has finished with. When the bytes here were
 * never agreed with the index (changed since, while a member's version was on its way), or were
 * this computer's own change that a member's concurrent change won over, they are moved aside as
 * "(conflicted copy)" first — as a note's text is — and then shared like any new file.
 */
const Y = require('yjs');
const { BLOB_MAX } = require('./paths');
const { readBytes, writeBytes, setAside, sha, scan } = require('./folder');
const { permissionToken, assertPermission, canWrite, recover } = require('./bridgePermissions');

/** The index item that last set this file's entry, as `[client, clock]`. */
const itemOf = (bridge, fileId) => { const id = bridge.docs.files._map.get(fileId)?.id; return id ? [id.client, id.clock] : null; };

/**
 * Whether the entry now in the index was made by someone who had seen `mine` (this computer's
 * change): every Yjs item records what it was written after. Unknown (a history checkpointed away)
 * counts as not seen, so the copy here is kept rather than guessed lost.
 */
function supersedes(bridge, fileId, mine) {
  try {
    let item = bridge.docs.files._map.get(fileId);
    for (let steps = 0; item?.origin && steps < 10000; steps += 1) {
      if (item.origin.client === mine[0] && item.origin.clock === mine[1]) return true;
      item = Y.getItem(bridge.docs.index.store, item.origin);
    }
  } catch { /* not in this computer's history */ }
  return false;
}

async function syncBlob(bridge, fileId, entry, relPath, file, agree) {
  const permission = permissionToken(bridge), record = bridge.store.synced(fileId);
  if (record && record.mtime === file.mtimeMs && record.size === file.size && record.hash === entry.hash) return;
  if (file.size > BLOB_MAX) return; // grown past sharing: members keep the last shared version
  const bytes = await readBytes(bridge.vault, relPath);
  assertPermission(bridge, permission);
  const hash = sha(bytes);
  if (hash !== entry.hash) {
    if (!canWrite(bridge, fileId)) {
      await recover(bridge, relPath, bytes, 'Outside edit to a read-only shared file', permission);
      bridge.onBlobNeeded(fileId, entry); return;
    }
    if (record && record.hash === hash && entry.hash) { bridge.onBlobNeeded(fileId, entry); return; }
    bridge.docs.update(fileId, { hash, size: bytes.length }, 'disk');
    await agree(fileId, relPath, bytes);
    // This version is this computer's own: remembered, so a concurrent one replacing it keeps a copy.
    bridge.store.setSynced(fileId, { ...bridge.store.synced(fileId), mine: itemOf(bridge, fileId) });
    return;
  }
  await agree(fileId, relPath, bytes);
}

async function readBlob(bridge, fileId) {
  const entry = bridge.docs.entry(fileId), relPath = bridge.onDisk.get(fileId);
  if (!entry || entry.kind !== 'blob' || !relPath) return null;
  const bytes = await readBytes(bridge.vault, relPath).catch(() => null);
  return bytes && sha(bytes) === entry.hash ? bytes : null;
}

async function writeBlob(bridge, fileId, bytes, agree) {
  const problems = await bridge.prepareLayout(await scan(bridge.vault));
  if (problems.has(fileId)) throw new Error(problems.get(fileId).reason);
  const permission = permissionToken(bridge);
  const entry = bridge.docs.entry(fileId), relPath = bridge.layout().get(fileId);
  if (!entry || entry.kind !== 'blob' || entry.deleted || !relPath) return;
  if (bytes.length > BLOB_MAX || sha(bytes) !== entry.hash) throw new Error('A shared file arrived damaged and was not saved');
  const disk = await readBytes(bridge.vault, relPath).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  assertPermission(bridge, permission);
  const here = disk && sha(disk);
  if (disk && here !== entry.hash && !canWrite(bridge, fileId))
    await recover(bridge, relPath, disk, 'Outside edit to a read-only shared file', permission);
  else if (disk && here !== entry.hash) {
    const record = bridge.store.synced(fileId);
    const finished = record?.hash === here && (!record.mine || supersedes(bridge, fileId, record.mine));
    if (!finished) await setAside(bridge.vault, relPath, { guard: () => assertPermission(bridge, permission) });
  }
  await writeBytes(bridge.vault, relPath, bytes, { guard: () => assertPermission(bridge, permission) });
  await agree(fileId, relPath, bytes);
}

module.exports = { syncBlob, readBlob, writeBlob };
