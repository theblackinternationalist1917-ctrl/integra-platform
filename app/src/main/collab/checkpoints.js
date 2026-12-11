'use strict';
// Checkpoints contain fresh CRDT identities and visible state only. Old pending
// structures, deletion sets and offline updates cannot cross a permission change.
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { openNoFollow } = require('../noFollow');
const { isPrivate, makePrivate, placePrivate } = require('../privateAcl');
const Y = require('yjs');
const { digest } = require('./permissions');
const { writeVerifiedRoster } = require('./rosterPermissions');
const { serialQueue } = require('./privateFile');
const { copyAgenda } = require('./agenda');
const { copyChat } = require('./chat');
const { copyFaces } = require('./faces');
const { copyComments } = require('./noteComments');
const { copyPins } = require('./groupPins');
const { copyGroups } = require('./groups');
const { copyGroupChat } = require('./groupChat');
const { copyDms } = require('./dms');
const { copyClaims } = require('./inviteClaims');
const { copyAreaKeys } = require('./areas');
const { sealNote } = require('./checkpointSeal');

const HASH = /^[0-9a-f]{64}$/;
const MAX_BYTES = 64 * 1024 * 1024;

class Checkpoints {
  constructor(dir) { this.dir = dir; this.writes = serialQueue(); }
  async open() { await fs.mkdir(this.dir, { recursive: true, mode: 0o700 }); return this; }
  file(hash) { if (!HASH.test(hash)) throw new Error('Invalid checkpoint hash'); return path.join(this.dir, hash); }
  async get(hash) {
    let handle;
    try {
      handle = await openNoFollow(this.file(hash), constants.O_RDONLY | constants.O_NONBLOCK);
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || !await isPrivate(this.file(hash), stat) || stat.size > MAX_BYTES) throw new Error('Invalid checkpoint file');
      const bytes = await handle.readFile();
      if (digest(bytes) !== hash) {
        // Damaged on this computer (a crash mid-write): its name is its hash, so the right bytes can
        // only be fetched again from a member. Kept, the vault could never activate this policy.
        await fs.rm(this.file(hash), { force: true });
        return null;
      }
      return bytes;
    } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    finally { await handle?.close(); }
  }
  async put(bytes, expected = digest(bytes)) {
    bytes = Buffer.from(bytes);
    if (bytes.length > MAX_BYTES || digest(bytes) !== expected) throw new Error('Invalid checkpoint contents');
    return this.writes(async () => {
      // Content-addressed files are immutable. Replacing a duplicate receipt would
      // unlink an inode that another peer is reading and fail its single-link check.
      if (await this.get(expected)) return { hash: expected, size: bytes.length };
      const file = this.file(expected), temp = `${file}.${crypto.randomUUID()}.tmp`;
      try {
        const handle = await fs.open(temp, 'wx', 0o600);
        try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
        await makePrivate(temp);
        await placePrivate(temp, file);
      } finally { await fs.rm(temp, { force: true }); }
      return { hash: expected, size: bytes.length };
    });
  }
}

async function captureCheckpoint(docs, checkpoints, current = () => {}, shared = null) {
  const index = new Y.Doc();
  const tree = docs.namespace?.(), layout = tree?.files || docs.layout(), files = index.getMap('files');
  for (const id of docs.files.keys()) {
    const entry = docs.entry(id);
    // The fresh policy rejects all previous envelopes, so obsolete file identities
    // need no tombstones here and no longer consume the next generation's capacity.
    if (entry && !entry.deleted) {
      const record = require('./pathRecords').fileRecord(entry, layout.get(id) || entry.path);
      files.set(id, docs.pathSeal ? docs.stored(id, record) : record); // an area's file stays sealed in the checkpoint
    }
  }
  // A record this computer cannot open still belongs to the vault: carried over untouched, never dropped.
  for (const id of docs.sealedOnly?.() || []) files.set(id, docs.files.get(id));
  for (const name of docs.emptyFolders()) {
    const rel = tree ? tree.folderPaths.get(name) : require('./paths').portableFolder(name);
    index.getMap('folders').set(rel, require('./pathRecords').folderRecord(name, docs.folders?.get(name), rel));
  }
  if (docs.index) { copyAgenda(docs.index, index); copyChat(docs.index, index); copyFaces(docs.index, index); copyComments(docs.index, index); copyPins(docs.index, index); copyGroups(docs.index, index); copyGroupChat(docs.index, index); require('./network').copyNetwork(docs.index, index); copyDms(docs.index, index); copyClaims(docs.index, index); copyAreaKeys(docs.index, index); }
  if (shared) writeVerifiedRoster(shared, index);
  else for (const map of ['devices', 'members']) for (const [key, value] of docs[map]) index.getMap(map).set(key, value);
  const cut = { index: await checkpoints.put(Y.encodeStateAsUpdate(index)), docs: {} };
  index.destroy(); current();
  for (const [id, entry] of docs.live()) {
    if (entry.kind !== 'text') continue;
    const existing = await docs.text(id); current();
    const clean = new Y.Doc();
    clean.getText('body').insert(0, existing.getText('body').toString());
    cut.docs[id] = await checkpoints.put(sealNote(shared, docs, id, Y.encodeStateAsUpdate(clean))); // an area's body stays sealed
    clean.destroy(); current();
  }
  return cut;
}

module.exports = { Checkpoints, captureCheckpoint, MAX_BYTES };
