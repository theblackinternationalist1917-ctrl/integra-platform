'use strict';
/*
 * Area notes on the wire and in the signed-state evidence (plan 03 §5.4, points 2–5). A note inside a folder area is
 * signed as ciphertext — areaSeal.js bytes — so the signature and hash cover what travels: every relay can check who
 * wrote it and that the author may write there, and pass it on, without the words. A device holding the area's key
 * for that epoch opens it after verifying; any other keeps the ciphertext (to relay) and applies nothing.
 *
 * History from before the area existed is plain and stays accepted as it is; only new writes are sealed.
 * An update sealed under a different area than the note's own is refused.
 */
const areas = require('./areas');
const areaSeal = require('./areaSeal');
const { personOf } = require('./groups');
const serving = require('./sealedServing');

const context = (docId) => `note:${docId}`;
const blobContext = (fileId, hash) => `blob:${fileId}:${hash}`;

/** The scopes a vault seals under: its folder areas, then (once it has one) the Everyone scope that covers the rest. */
const scopesOf = (permissions) => [...(permissions?.areas || []), ...(areas.everyoneArea(permissions) ? [areas.everyoneArea(permissions)] : [])];
/** The scope a path lies in: its folder area, else the Everyone scope, else none (a vault that does not seal everything yet). */
const scopeFor = (permissions, path) => areas.areaFor(permissions?.areas || [], path) || areas.everyoneArea(permissions);

/** What the vault's documents need to seal and open index path records (docs.js pathSeal). */
function pathSealFor(shared) {
  const list = () => scopesOf(shared.permissions);
  return { areaOf: (path) => scopeFor(shared.permissions, path),
    keyFor: (areaId, epoch) => {
      const area = list().find((a) => a.id === areaId);
      return area && shared.docs && !serving.engaged(shared) && Number.isSafeInteger(epoch) && epoch <= area.epoch ? areas.openKey(shared.docs.index, area, epoch, shared.device) : null;
    } };
}

function transportFor(shared) {
  const list = () => scopesOf(shared.permissions);
  /** The scope a note's current path lies in, or null. The index itself is never sealed here. */
  function areaOfDoc(docId) {
    if (docId === 'index') return null;
    const entry = shared.docs.entry(docId);
    if (entry) return scopeFor(shared.permissions, entry.path);
    const sealed = shared.docs.sealedArea?.(docId); // a record this device cannot open still names its area
    return sealed ? list().find((a) => a.id === sealed) || null : null;
  }
  const keyFor = (areaId, epoch) => {
    const area = list().find((a) => a.id === areaId);
    return area && !serving.engaged(shared) && Number.isSafeInteger(epoch) && epoch <= area.epoch ? areas.openKey(shared.docs.index, area, epoch, shared.device) : null;
  }; // locked and sealing everything: no content key is opened at all (sealedServing.js)
  /** What to sign and send for a note's plain Yjs bytes: sealed when the note is in an area, as they were. */
  function seal(docId, plain) {
    const area = areaOfDoc(docId);
    if (!area) return Buffer.from(plain);
    const key = keyFor(area.id, area.epoch);
    if (!key) throw new Error('You do not hold the key for this folder');
    return areaSeal.sealBytes(key, area.id, area.epoch, context(docId), plain);
  }
  /**
   * `{ plain }` the Yjs bytes to apply; `{ opaque: true }` ciphertext this device cannot open (keep and relay, apply
   * nothing). Throws for a seal that does not belong to the note or whose bytes are damaged.
   */
  function open(docId, payload) {
    if (serving.relayOnly(shared, docId)) return { opaque: true }; // locked: even history that was never sealed is kept, not read
    const head = areaSeal.peek(payload);
    if (!head) return { plain: payload };
    const area = areaOfDoc(docId);
    if (!area || area.id !== head.area) {
      // Two folder areas never share a note. A note that has moved between a folder and the vault-wide scope still has
      // history sealed under the other: opened with that key if this device holds it.
      if (area && area.id !== areas.EVERYONE_ID && head.area !== areas.EVERYONE_ID) throw new Error('Shared state is sealed for another folder');
      if (!area) return { opaque: true }; // the area is no longer in the policy, or the note moved out: nothing to open it with
    }
    const key = keyFor(head.area, head.epoch);
    if (!key) return { opaque: true };
    const plain = areaSeal.openBytes(() => key, context(docId), payload);
    if (!plain) throw new Error('Sealed shared state is damaged');
    return { plain };
  }
  /** Whether `author` (a device's public key, hex) may write the note: outside areas, anyone the policy allows. */
  function mayWrite(docId, author) {
    const area = shared.docs && areaOfDoc(docId);
    if (!area || area.id === areas.EVERYONE_ID) return true; // outside every folder: anyone the policy admits (permissions.canWrite decides)
    const entry = shared.roster.entry(author);
    const person = entry && personOf(entry);
    if (!person) return false;
    const ctx = areas.contextOf(shared.permissions, shared.docs.index, shared.roster.list(), (d) => shared.permissions.isAdmin(d));
    return areas.accessOf(area, person, ctx, areas.everyoneOf(shared.roster.list())) === 'write';
  }
  /** A media file's bytes for the wire: sealed under the scope its path lies in (none: plain, a vault that seals nothing yet). */
  function sealBlob(fileId, entry, plain) {
    const area = scopeFor(shared.permissions, entry.path);
    if (!area) return Buffer.from(plain);
    const key = keyFor(area.id, area.epoch);
    if (!key) throw new Error('You do not hold the key for this file');
    return areaSeal.sealBytes(key, area.id, area.epoch, blobContext(fileId, entry.hash), plain);
  }
  /** `{ plain }` the file's bytes; `{ opaque: true }` sealed under a key this device lacks; throws for a seal that is not the file's own. */
  function openBlob(fileId, entry, payload) {
    if (serving.engaged(shared)) return { opaque: true };
    const head = areaSeal.peek(payload, areaSeal.MAX_SEALED_BLOB);
    if (!head) return { plain: payload };
    const key = keyFor(head.area, head.epoch);
    if (!key) return { opaque: true };
    const plain = areaSeal.openBytes(() => key, blobContext(fileId, entry.hash), payload, areaSeal.MAX_SEALED_BLOB);
    if (!plain) throw new Error('A sealed shared file is damaged');
    return { plain };
  }
  /** Whether this device holds the key a file at this path is sealed under (true for a path no scope covers). */
  function holdsBlobKey(entry) {
    const area = scopeFor(shared.permissions, entry.path);
    return !area || Boolean(keyFor(area.id, area.epoch));
  }
  return { areaOfDoc, seal, open, mayWrite, sealBlob, openBlob, holdsBlobKey };
}

module.exports = { transportFor, pathSealFor, scopeFor, scopesOf };
