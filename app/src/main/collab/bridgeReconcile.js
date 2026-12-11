'use strict';
const { capture, assertCurrent } = require('../vaultBoundary');
const { scan, readText, readBytes } = require('./folder');
const { BLOB_MAX, pathKey } = require('./paths');
const { historyMissing } = require('./bridgeHistory');
const { permissionToken, assertPermission, canChangeIndex, whyNotIndex } = require('./bridgePermissions');
const { importFile } = require('./bridgeImport');
const { recoverDirectories, spellDirectories, holdDirectoryFiles } = require('./directorySpelling');
const { observeSpelling } = require('./diskSpelling');
const { importFolders } = require('./bridgeFolders');

async function reconcile(bridge, ops) {
    const permission = permissionToken(bridge);
    const owner = capture(bridge.vault);
    const skipped = new Map(), problems = new Map();
    const guard = () => { assertCurrent(bridge.vault, owner); assertPermission(bridge, permission); };
    const context = { ...bridge, guard };
    bridge.heldDirectoryMoves = await recoverDirectories(context, problems);
    holdDirectoryFiles(bridge.heldDirectoryMoves, bridge.docs, bridge.onDisk, problems);
    const disk = await scan(bridge.vault, skipped);
    assertPermission(bridge, permission); if (historyMissing(bridge, 'index')) return;
    observeSpelling(bridge, disk);
    await importFolders(bridge, disk, problems); bridge.layoutCache = null;
    const layout = bridge.layout();
    await bridge.prepareLayout(disk, problems);
    // A file the index has deleted, still in the folder: a member removed it. Only a deletion a
    // member made says so — an entry bridge computer cannot read or place is let go, its file kept.
    for (const [fileId, have] of [...bridge.onDisk]) {
      const entry = bridge.docs.entry(fileId);
      if (entry && !entry.deleted && layout.has(fileId)) continue;
      if (problems.has(fileId)) continue;
      try {
        if (entry?.deleted && disk.has(have)) { await ops.trash(have); disk.delete(have); }
        ops.forget(fileId);
      } catch (error) { guard(); problems.set(fileId, { path: have, reason: String(error.message || error) }); disk.delete(have); }
    }
    const vanished = [];
    for (const [fileId, want] of layout) {
      guard();
      if (problems.has(fileId)) { disk.delete(bridge.onDisk.get(fileId) || want); disk.delete(want); continue; }
      const entry = bridge.docs.entry(fileId), have = bridge.onDisk.get(fileId);
      try {
        const file = have && disk.get(have);
        if (!file) {
          if (have) vanished.push(fileId);
          else if (entry.kind === 'text') {
            await ops.writeText(fileId);
            // Placement may agree an existing checkpoint file that had no local metadata.
            // Consume it from this scan before considering unclaimed files for import.
            const placed = bridge.onDisk.get(fileId);
            if (placed) disk.delete(placed);
          }
          else bridge.onBlobNeeded(fileId, entry);
          continue;
        }
        disk.delete(have);
        if (entry.kind === 'text') await ops.syncText(fileId, have, file);
        else await ops.syncBlob(fileId, entry, have, file);
      } catch (error) {
        guard(); if (have) disk.delete(have);
        problems.set(fileId, { path: want, reason: String(error.message || error) });
      }
    }
    // What is left in the folder is new to the index — unless it is a vanished file, moved.
    const byHash = new Map();
    for (const fileId of vanished) {
      const record = bridge.store.synced(fileId);
      if (record?.hash) byHash.set(record.hash, fileId);
    }
    for (const file of disk.values()) {
      if (file.size > BLOB_MAX) { skipped.set(file.path, `It is larger than ${BLOB_MAX / 1024 / 1024} MB`); continue; } // bridge computer's own
      try {
        const moved = byHash.size ? await ops.hashOnDisk(file.path) : null;
        const fileId = moved && byHash.get(moved);
        assertPermission(bridge, permission);
        if (fileId) {
          const why = whyNotIndex(bridge, [bridge.docs.entry(fileId)?.path, file.path], { metadata: true });
          if (why) {
            // A read-only file moved outside Integra: the shared one goes back where it was (below);
            // bridge copy is left here, on bridge computer only, and said so.
            skipped.set(file.path, `A read-only shared file, moved here outside Integra (${why}); the shared copy stays at ${bridge.docs.entry(fileId)?.path}`);
            continue;
          }
          byHash.delete(moved);
          vanished.splice(vanished.indexOf(fileId), 1);
          bridge.docs.update(fileId, { path: file.path }, 'disk');
          await ops.agree(fileId, file.path, bridge.docs.entry(fileId).kind === 'text' ? await readText(bridge.vault, file.path) : await readBytes(bridge.vault, file.path));
        } else {
          const why = await importFile(bridge, file, (...args) => ops.agree(...args));
          if (why) skipped.set(file.path, why);
        }
      } catch (error) {
        // Permissions changing under the sync ends bridge pass, as before; anything else is bridge file's alone.
        if (/permissions (changed|are not ready)/i.test(error?.message)) throw error;
        skipped.set(file.path, String(error?.message || error));
      }
    }
    for (const fileId of vanished) {
      const entry = bridge.docs.entry(fileId);
      if (!canChangeIndex(bridge, [entry?.path], { metadata: true })) {
        try {
          if (entry?.kind === 'text') await ops.writeText(fileId);
          else if (entry) bridge.onBlobNeeded(fileId, entry);
        } catch (error) { guard(); problems.set(fileId, { path: layout.get(fileId), reason: String(error.message || error) }); }
        continue;
      }
      assertPermission(bridge, permission); bridge.docs.remove(fileId, 'disk'); ops.forget(fileId);
    }
    bridge.heldDirectoryMoves = await spellDirectories(context, problems);
    holdDirectoryFiles(bridge.heldDirectoryMoves, bridge.docs, bridge.onDisk, problems);
    bridge.layoutCache = null;
    const changed = JSON.stringify([...skipped]) !== JSON.stringify([...bridge.notShared]);
    const placementChanged = JSON.stringify([...problems]) !== JSON.stringify([...bridge.materializationProblems]);
    bridge.materializationProblems = problems;
    bridge.notShared = skipped;
    if (changed || placementChanged) bridge.onNotShared();
  }
module.exports = { reconcile };
