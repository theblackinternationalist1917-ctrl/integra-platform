'use strict';
const { pathKey, portablePath, portableFolder } = require('./paths');
const { canChangeIndex } = require('./bridgePermissions');
/** Observe local casing before folded lookups can mistake another physical leaf
 * for the previously agreed identity. Remote path changes keep their precedence. */
function observeFolders(bridge, disk) {
  const tree = bridge.docs.namespace(), previous = bridge.store.manifest.folders || {};
  for (const [raw, placed] of Object.entries(previous)) {
    const physical = typeof placed === 'string' ? placed : raw, desired = tree.folderPaths.get(raw);
    if (!desired || desired.normalize('NFC') !== physical.normalize('NFC')) continue;
    const actual = [...disk.directoryPaths].filter(rel => pathKey(rel) === pathKey(physical));
    if (actual.length !== 1 || actual[0].normalize('NFC') === physical.normalize('NFC')
      || !canChangeIndex(bridge, [physical, actual[0]], { metadata: true, tree: true })) continue;
    const from = physical, to = actual[0], under = rel => rel === from || rel.startsWith(`${from}/`);
    bridge.docs.index.transact(() => {
      for (const [key, rel] of tree.folderPaths) if (under(rel)) {
        const next = to + rel.slice(from.length), safe = portableFolder(next); bridge.docs.folders.delete(key);
        if (bridge.permissions?.insideArea?.(safe)) continue;
        bridge.docs.folders.set(safe, require('./pathRecords').folderRecord(next, null, safe));
      }
      for (const [id, rel] of tree.files) if (under(rel)) bridge.docs.update(id, { path: to + rel.slice(from.length) }, 'disk');
    }, 'disk');
    for (const [id, have] of bridge.onDisk) if (under(have)) {
      const next = to + have.slice(from.length); bridge.onDisk.set(id, next);
      const record = bridge.store.synced(id); if (record) bridge.store.setSynced(id, { ...record, path: next });
    }
  }
}
function observeSpelling(bridge, disk) {
  observeFolders(bridge, disk); bridge.layoutCache = null;
  const layout = bridge.layout(), changes = [];
  for (const [id, have] of [...bridge.onDisk]) {
    const want = layout.get(id); if (!want || have.normalize('NFC') !== want.normalize('NFC')) continue;
    const file = disk.get(have);
    if (!file) {
      if (disk.candidates(have).length > 1) { bridge.onDisk.delete(id); bridge.store.setSynced(id, null); }
      continue;
    }
    if (file.path.normalize('NFC') === have.normalize('NFC')) continue;
    if (pathKey(file.path) !== pathKey(have)) continue;
    if (canChangeIndex(bridge, [have, file.path], { metadata: true })) changes.push([id, portablePath(file.path)]);
    bridge.onDisk.set(id, file.path);
    const record = bridge.store.synced(id); if (record) bridge.store.setSynced(id, { ...record, path: file.path });
  }
  if (changes.length) bridge.docs.index.transact(() => { for (const [id, rel] of changes) bridge.docs.update(id, { path: rel }, 'disk'); }, 'disk');
  bridge.layoutCache = null;
}
module.exports = { observeSpelling };
