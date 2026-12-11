'use strict';
const fs = require('node:fs/promises');
const { pathKey, legacyFolder, portableFolder } = require('./paths');
const { canChangeIndex, assertPermission, permissionToken } = require('./bridgePermissions');
async function importFolders(bridge, disk, problems) {
  const token = permissionToken(bridge), previous = bridge.store.manifest.folders || {};
  for (const [rel, placed] of Object.entries(previous)) {
    const physical = typeof placed === 'string' ? placed : rel;
    if (bridge.docs.folders.has(rel) && !disk.directories.has(pathKey(physical))
      && canChangeIndex(bridge, [rel], { metadata: true, tree: true })) bridge.docs.index.transact(() => bridge.docs.folders.delete(rel), 'disk');
  }
  const reserved = bridge.docs.namespace().directories;
  for (const [rel, placed] of Object.entries(previous)) {
    const physical = typeof placed === 'string' ? placed : rel;
    if (bridge.docs.folders.has(rel) || reserved.has(pathKey(portableFolder(rel))) || !disk.emptyFolders.has(physical)) continue;
    try {
      assertPermission(bridge, token); await fs.rmdir(bridge.vault.resolve(physical)); assertPermission(bridge, token);
      disk.emptyFolders.delete(physical); disk.directories.delete(pathKey(physical));
    } catch (error) { assertPermission(bridge, token); problems.set(`folder:${rel}`, { path: physical, reason: error.message }); }
  }
  for (const raw of disk.emptyFolders) {
    const rel = portableFolder(raw);
    if (!legacyFolder(raw) || reserved.has(pathKey(rel)) || !canChangeIndex(bridge, [rel], { create: true, tree: true })) continue;
    if (bridge.permissions?.insideArea?.(rel)) continue; // folders inside an area stay on this disk: a marker would name them in the clear (plan 03 §5.4)
    assertPermission(bridge, token); bridge.docs.index.transact(() => bridge.docs.folders.set(rel, require('./pathRecords').folderRecord(raw, null, rel)), 'disk');
  }
}
async function placeFolders({ vault, docs, store, guard }, problems) {
  const placed = {};
  for (const [raw, rel] of docs.namespace().folderPaths) {
    try { guard(); await fs.mkdir(vault.resolve(rel), { recursive: true }); guard(); placed[raw] = rel; }
    catch (error) { guard(); problems.set(`folder:${raw}`, { path: rel, reason: error.message }); }
  }
  if (JSON.stringify(store.manifest.folders || {}) !== JSON.stringify(placed)) { store.manifest.folders = placed; await store.flush(); guard(); }
}
module.exports = { importFolders, placeFolders };
