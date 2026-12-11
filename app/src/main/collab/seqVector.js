'use strict';
/*
 * Reconciling sealed documents (plan 03 §5.4, plan 06 §5.8). A Yjs state vector needs the content, which a relay
 * that cannot open the seal does not have. Each signed state (signedState.js, version 2) instead says where it stands in its
 * author's run of states for one document: `seq` 1, 2, 3 …, and a snapshot also `covers` the highest seq of each author it
 * stands in for. Two devices compare per-author vectors, `{ author: highest seq held without a gap }`, and send each other
 * what the vector lacks. Version-1 states (written before the vault sealed everything) carry no seq: they are always sent,
 * as they were.
 */

const MAX_AUTHORS = 400;

/** `{ author: n }`: for each author, the highest seq held with no gap after the base the snapshots give. */
function vectorOf(records) {
  const base = new Map(), held = new Map();
  const raise = (author, n) => { if (n > (base.get(author) || 0)) base.set(author, n); };
  for (const { header } of records) {
    if (header.v !== 2) continue;
    for (const [author, n] of Object.entries(header.covers)) raise(author, n);
    if (header.snapshot) raise(header.author, header.seq); // a snapshot stands in for itself too
    if (!held.has(header.author)) held.set(header.author, new Set());
    held.get(header.author).add(header.seq);
  }
  const out = {};
  for (const author of new Set([...base.keys(), ...held.keys()])) {
    let n = base.get(author) || 0;
    const seqs = held.get(author);
    while (seqs?.has(n + 1)) n += 1;
    if (n > 0) out[author] = n;
  }
  return out;
}

/** A vector from a peer, checked: author → positive integer, few enough to travel in a frame header. Null when it is not one. */
function readVector(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entries = Object.entries(raw);
  if (entries.length > MAX_AUTHORS || !entries.every(([a, n]) => /^[0-9a-f]{64}$/.test(a) && Number.isSafeInteger(n) && n >= 1)) return null;
  return Object.fromEntries(entries);
}

/** Whether `vector` already accounts for a state: it is a version-2 state at or below the vector's mark for its author. */
const covered = (header, vector) => header.v === 2 && (vector[header.author] || 0) >= header.seq;

/** The records a device whose vector is `vector` lacks. Version-1 records have no seq and are always included. */
const missingFrom = (records, vector) => records.filter(({ header }) => !covered(header, vector));

/** Whether a snapshot, now held, makes `record` redundant: the snapshot stands in for that author's states up to its seq. */
function supersededBy(snapshot, record) {
  return snapshot.v === 2 && snapshot.snapshot && record.header.v === 2 && record.header.sig !== snapshot.sig
    && (snapshot.covers[record.header.author] || 0) >= record.header.seq;
}

/** The highest seq this device has used as `author` in the records, so its next state follows it. */
function lastOf(records, author) {
  let last = 0;
  for (const { header } of records) {
    if (header.v !== 2) continue;
    if (header.author === author && header.seq > last) last = header.seq;
    if ((header.covers[author] || 0) > last) last = header.covers[author];
  }
  return last;
}

/** What to say a document's holder lacks nothing of: this device's vector, in a vault that seals everything and when it fits a frame; else null. */
function askVector(shared, docId) {
  if (!shared.permissions.everyone || !shared.runtime?.evidence) return null;
  const vector = vectorOf(shared.runtime.evidence.records(docId));
  return Object.keys(vector).length <= MAX_AUTHORS ? vector : null;
}

module.exports = { askVector, vectorOf, readVector, covered, missingFrom, supersededBy, lastOf, MAX_AUTHORS };
