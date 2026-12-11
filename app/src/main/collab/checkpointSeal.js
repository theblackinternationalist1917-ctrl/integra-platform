'use strict';
/*
 * Note bodies of a folder area inside checkpoints and recovery copies (plan 03 §5.4 point 2). A checkpoint is
 * content-addressed and travels to members who may not read the area, so its note bytes are areaSeal.js bytes too:
 * sealed by the device that makes the checkpoint (always a reader — the creator reads every area), opened only
 * by a device holding the area's key. A body sealed for another folder is refused; one this device cannot open
 * is `null` — kept and relayed by the checkpoint store, applied by nobody.
 */
const { transportFor } = require('./areaTransport');
const areaSeal = require('./areaSeal');

/** The transport of a computer, seen through `shared` and the `docs` that hold the index being captured or opened. */
const via = (shared, docs) => transportFor({ get permissions() { return shared.permissions; }, docs, device: shared.device, roster: shared.roster });

/** The bytes to store for a note's plain Yjs state: sealed when the note lies in an area. */
function sealNote(shared, docs, docId, plain, rel = null) {
  if (!shared || !docs?.pathSeal) return Buffer.from(plain);
  if (rel && !docs.entry(docId)) { // a file the index does not hold yet (a recovery copy's new file): its path decides
    const area = docs.pathSeal.areaOf(rel), key = area && docs.pathSeal.keyFor(area.id, area.epoch);
    if (area && !key) throw new Error('You do not hold the key for this folder');
    return area ? areaSeal.sealBytes(key, area.id, area.epoch, `note:${docId}`, plain) : Buffer.from(plain);
  }
  return via(shared, docs).seal(docId, plain);
}

/** The plain Yjs bytes of a stored note body, or null when it is sealed for a folder this device cannot open. */
function openNote(shared, docs, docId, bytes) {
  if (!shared || !docs?.pathSeal) return areaSeal.peek(bytes) ? null : bytes;
  const opened = via(shared, docs).open(docId, bytes);
  return opened.plain || null;
}

module.exports = { sealNote, openNote };
