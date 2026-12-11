'use strict';
// The roster remains repairable during lockdown. File metadata and effective paths
// are checked on a staged CRDT, including collisions created by otherwise new files.
const Y = require('yjs');
const { VaultDocs } = require('./docs');
const { pathKey, kindOf, cleanPath, cleanFolder } = require('./paths');
const { validateRoots, validateLockedRoster, isAdmitted } = require('./rosterPermissions');
const { MAX_FILES } = require('./permissions');
const { validateAgenda } = require('./agenda');
const { validateChat } = require('./chat');
const { validateFaces } = require('./faces');
const { validateComments } = require('./noteComments');
const { validatePins } = require('./groupPins');
const { validateGroups, readGroups } = require('./groups');
const { validateGroupChat } = require('./groupChat');
const { validateDms } = require('./dms');
const { validateClaims } = require('./inviteClaims');
const { personOf } = require('./groups');
const { validateAreaKeys, contextOf } = require('./areas');
const MAX_INDEX_BYTES = 16 * 1024 * 1024;
function indexLimit(shared) {
  const limit = shared.docs.store?.docLimit || 32 * 1024 * 1024;
  return Math.min(MAX_INDEX_BYTES, limit, Math.max(1024, Math.floor(limit / 2)));
}

const ordered = map => [...map].sort(([a], [b]) => a.localeCompare(b));
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function view(doc, pathSeal = null) {
  const docs = new VaultDocs({ store: null, vaultId: '' });
  docs.pathSeal = pathSeal;
  docs.index.destroy(); docs.index = doc;
  docs.files = doc.getMap('files'); docs.folders = doc.getMap('folders');
  return docs;
}
function validateCapacity(docs, { liveOnly = false } = {}) {
  let files = 0;
  for (const id of docs.files.keys()) {
    const raw = docs.files.get(id), entry = docs.entry(id);
    if (raw?.pathVersion !== undefined && (raw.pathVersion !== 2 || !entry)) throw new Error('Invalid or unsupported portable shared path');
    if (entry && (!liveOnly || !entry.deleted) && ++files > MAX_FILES) {
      throw new Error(`A shared vault can retain at most ${MAX_FILES.toLocaleString('en-US')} files; ask an administrator to checkpoint deleted files`);
    }
  }
  for (const [name, raw] of docs.folders) if (raw?.pathVersion !== undefined && (raw.pathVersion !== 2 || !cleanFolder(name))) throw new Error('Invalid or unsupported portable shared folder');
  for (const rel of docs.layout().values()) if (!cleanPath(rel)) throw new Error('Shared file collisions produce an invalid path; rename the conflicting file first');
}
function metadataSize(docs) {
  const projected = new Y.Doc();
  try {
    const tree = docs.namespace(), layout = tree.files, files = projected.getMap('files');
    for (const [id, entry] of docs.live()) files.set(id, require('./pathRecords').fileRecord(entry, layout.get(id) || entry.path));
    for (const [name, rel] of tree.folderPaths) projected.getMap('folders').set(rel, require('./pathRecords').folderRecord(name, docs.folders.get(name), rel));
    return Y.encodeStateAsUpdate(projected).length;
  } finally { projected.destroy(); }
}
function validateIndex(shared, update, { author, index = shared.docs.index, locked = shared.permissions.locked, historical = false } = {}) {
  const staged = new Y.Doc();
  try {
    Y.applyUpdate(staged, Y.encodeStateAsUpdate(index));
    Y.applyUpdate(staged, update);
    validateRoots(staged);
    if (staged.store.pendingStructs || staged.store.pendingDs) throw new Error('Incomplete shared file metadata is not permitted');
    const before = view(index, shared.docs.pathSeal), after = view(staged, shared.docs.pathSeal), p = shared.permissions;
    validateCapacity(after);
    if (!historical && !require('./network').canWrite(shared, author)
      && (!equal(ordered(before.files), ordered(after.files)) || !equal(ordered(before.folders), ordered(after.folders)))) {
      throw new Error('Only network administrators and selected contributors can edit the library files');
    }
    if (!historical) require('./areaIndexWrites').validate(shared, index, staged, author);
    validateAgenda(index, staged, { locked });
    require('../workflows/legacyFence').validate(shared, index, staged);
    validateChat(index, staged, { vaultId: shared.id, locked });
    validateFaces(index, staged, { vaultId: shared.id, locked, historical, admitted: (device) => isAdmitted(shared, staged, device) });
    // An unsigned author is no one's administrator (isAdmin() with no argument means this computer).
    const admin = typeof author === 'string' && p.isAdmin(author);
    require('./network').validateNetwork(index, staged, { author, isAdmin: admin, locked, historical });
    validateComments(index, staged, { vaultId: shared.id, locked, author, isAdmin: admin, historical });
    validatePins(index, staged, { locked, isAdmin: admin, canPin: admin || p.memberPins, live: new Set(after.live().map(([id]) => id)), historical });
    validateGroups(index, staged, { author, isAdmin: admin, locked, historical });
    validateGroupChat(index, staged, { vaultId: shared.id, locked, isAdmin: admin, groups: new Set(readGroups(staged).map((g) => g.id)), historical });
    validateDms(index, staged, { vaultId: shared.id, author, locked, historical, personOf: (device) => { const e = shared.roster.entry(device); return e ? personOf(e) : null; } });
    if (staged.share.has('areaKeys') || index.share.has('areaKeys') || p.areas?.length || p.everyone) { const rows = shared.roster.list();
      validateAreaKeys(index, staged, { author, locked, historical, areas: p.areas || [], members: rows, isAdmin: (device) => p.isAdmin(device), ctx: contextOf(p, staged, rows, (device) => p.isAdmin(device)) }); }
    validateClaims(index, staged, { vaultId: shared.id, author, isAdmin: admin, locked, historical, personOf: (device) => { const e = shared.roster.entry(device); return e ? personOf(e) : null; } });
    if (metadataSize(after) > indexLimit(shared)) throw new Error('Shared metadata capacity reached; an administrator checkpoint is needed');
    if (locked) {
      validateLockedRoster(shared, staged, { historical });
      // A replay restores a state accepted before the lock: its file list is history, not a change.
      if (!historical && (!equal(ordered(before.files), ordered(after.files)) || !equal(ordered(before.folders), ordered(after.folders)))) {
        throw new Error('The shared vault is locked');
      }
    } else {
      const oldLayout = before.layout(), nextLayout = after.layout();
      for (const id of p.readOnly) {
        const old = before.files.get(id), next = after.files.get(id);
        // Replay compares a past state with the state on disk, where an earlier admin edit may already
        // be the difference: authorship is not known per record any more, so content may differ.
        const contentOnly = old?.kind === 'blob' && (historical || p.isAdmin(author))
          && equal({ ...old, hash: null, size: null }, { ...next, hash: null, size: null });
        if ((!equal(old, next) && !contentOnly) || oldLayout.get(id) !== nextLayout.get(id)) {
          throw new Error('Protected shared files cannot be moved, replaced, or deleted');
        }
      }
    }
  } finally { staged.destroy(); }
}

function permission(shared, relPath, options = {}, authority = {}) {
  const p = shared.permissions;
  const readOnly = p.readOnly;
  const locked = authority.locked ?? p.locked;
  const result = { allowed: false, shared: true, locked, policyHash: p.hash,
    isAdmin: p.isAdmin(), isCreator: p.isCreator, readOnly: false, reason: '' };
  if (!(authority.ready ?? p.ready) || p.busy) { result.reason = 'Wait for verified shared-vault permissions'; return result; }
  if (options.policyHash !== undefined && options.policyHash !== p.hash) {
    result.reason = 'Shared-vault permissions changed during this operation'; return result;
  }
  if (locked) { result.reason = p.conflicted ? 'Concurrent permission changes locked this vault; an administrator must resolve them' : 'The shared vault is locked'; return result; }
  const areaWhy = require('./areaIndexWrites').why(shared, String(relPath).split('\\').join('/'), options);
  if (areaWhy) { result.reason = areaWhy; return result; }
  const rel = pathKey(String(relPath).split('\\').join('/'));
  const ids = [...shared.docs.layout()].filter(([, name]) => {
    const key = pathKey(name);
    return key === rel || (options.tree && (rel === '' || key.startsWith(`${rel}/`)));
  }).map(([id]) => id);
  result.readOnly = ids.some(id => readOnly.has(id));
  const metadata = options.metadata || options.create || options.tree;
  if (options.create && !options.move && kindOf(relPath) && !ids.length) {
    let files = 0;
    for (const id of shared.docs.files.keys()) if (shared.docs.entry(id)) files++;
    if (files >= MAX_FILES) {
      result.reason = `A shared vault can retain at most ${MAX_FILES.toLocaleString('en-US')} files; ask an administrator to checkpoint deleted files`;
      return result;
    }
  }
  if (options.create || ids.some(id => shared.docs.entry(id)?.kind === 'blob')) {
    const source = typeof options.sourcePath === 'string' ? options.sourcePath : relPath;
    const moved = options.move ? [...shared.docs.layout().values()].filter(name => pathKey(name) === pathKey(source) || (options.tree && pathKey(name).startsWith(`${pathKey(source)}/`))).length : 0;
    const growth = options.move ? Math.max(0, Buffer.byteLength(relPath) - Buffer.byteLength(source)) * Math.max(1, moved) : Buffer.byteLength(relPath) + 4096;
    if (growth && metadataSize(shared.docs) + growth > indexLimit(shared)) {
      result.reason = 'Shared metadata capacity reached; an administrator checkpoint is needed';
      return result;
    }
  }
  if (!require('./network').canWrite(shared)) { result.reason = 'Only network administrators and selected contributors can edit the library files'; return result; }
  result.allowed = ids.every(id => !readOnly.has(id) || (!metadata && p.isAdmin()));
  if (!result.allowed) result.reason = metadata ? 'Clear read-only protection before renaming or deleting this file' : 'This shared file is read only';
  return result;
}

module.exports = { validateIndex, validateCapacity, permission, metadataSize, indexLimit, MAX_INDEX_BYTES };
