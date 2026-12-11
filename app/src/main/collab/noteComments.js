'use strict';
/*
 * Comments on a note in a shared vault: one more map in its index document, so they travel the
 * way its chat does (chat.js) — encrypted, relayed by whoever is online, checked by every member,
 * frozen in lockdown, and kept on each computer while Integra is closed. They are not part of the
 * note: its file stays plain Markdown, with nothing in it to clean up.
 *
 *   comments   `<32 hex>`   one of three signed entries, by `from` (the device that wrote it)
 *     thread   { k:'c', file, a, q, text, at, by, from, sig }   a comment on a passage of a note
 *     reply    { k:'r', file, to, text, at, by, from, sig }     an answer in a thread (`to` is its id)
 *     state    { k:'s', file, to, open, at, by, from, sig }     a thread resolved (open 0) or reopened (1)
 *
 * `a` says which passage, as JSON text: two relative positions into the note's shared text (they
 * follow the passage as the note is edited around it) and its offset when written. `q` is the
 * passage's own words, so a thread is still legible, and findable, once edits or a permission
 * checkpoint (which rebuilds each note's text) have left the positions with nothing to point at.
 *
 * Every entry is signed over the vault, its id and its fields, so it says who wrote it however it
 * arrived. Threads and replies never change. A thread's state sits at a key derived from the
 * thread, so each has one, and a newer one replaces an older. Anyone in the vault may comment,
 * reply and resolve; a comment is removed by its writer or an administrator, and a thread's
 * replies and state go with it.
 *
 * Nothing here refuses an entry because of what else is, or is not, in the vault (the note being
 * gone, the thread being gone): members receive things in different orders, and refusing one would
 * stall every later change from that member. Readers leave such entries out instead.
 */
const Y = require('yjs');
const crypto = require('node:crypto');
const { sign, verify, cleanName } = require('./keys');
const { FILE_ID } = require('./docs');

const COMMENTS = 'comments';
const ID = /^[0-9a-f]{32}$/;
const DEVICE = /^[0-9a-f]{64}$/;
const SIG = /^[0-9a-f]{128}$/;
const LABEL = 'integra/comment/v1';
const MAX_TEXT = 4000;
const MAX_QUOTE = 300;
const MAX_ANCHOR = 1024;
const MAX_ENTRIES = 3000;
const ENTRY_BYTES = 8 * 1024;
const TOTAL_BYTES = 4 * 1024 * 1024;
/** What an arriving update may leave: twice what a writer keeps, so two members writing to a full map both get in (as chat.js). */
const ACCEPT_ENTRIES = 2 * MAX_ENTRIES;
const ACCEPT_BYTES = 2 * TOTAL_BYTES;
const AHEAD_MS = 24 * 60 * 60 * 1000;

const entries = (doc) => (doc.share.has(COMMENTS) ? [...doc.getMap(COMMENTS).entries()] : []);
const plain = (raw) => raw && typeof raw === 'object' && !Array.isArray(raw) && !(raw instanceof Y.AbstractType);
const sizeOf = (value) => {
  if (!plain(value)) throw new Error('Invalid shared comment');
  return Buffer.byteLength(JSON.stringify(value));
};
/** Where a thread's state lives: fixed by the thread, so it can be neither duplicated nor forged for another. */
const stateKey = (thread) => crypto.createHash('sha256').update(`integra/comment-state/${thread}`).digest('hex').slice(0, 32);

const FIELDS = { c: ['file', 'a', 'q', 'text', 'at', 'by', 'from'], r: ['file', 'to', 'text', 'at', 'by', 'from'], s: ['file', 'to', 'open', 'at', 'by', 'from'] };
const body = (vaultId, id, k, value) => Buffer.from(JSON.stringify([LABEL, vaultId, id, k, ...FIELDS[k].map((f) => value[f])]));

function anchorOk(text) {
  if (typeof text !== 'string' || text.length > MAX_ANCHOR) return false;
  try {
    const a = JSON.parse(text);
    return plain(a) && plain(a.s) && plain(a.e) && Number.isSafeInteger(a.o) && a.o >= 0;
  } catch { return false; }
}

function fieldsOk(k, v) {
  if (!FILE_ID.test(v.file) || !Number.isSafeInteger(v.at) || v.at <= 0 || typeof v.by !== 'string' || v.by !== cleanName(v.by) || !DEVICE.test(v.from)) return false;
  if (k === 'c') return anchorOk(v.a) && typeof v.q === 'string' && v.q.length <= MAX_QUOTE && typeof v.text === 'string' && !!v.text.trim() && v.text.length <= MAX_TEXT;
  if (k === 'r') return ID.test(v.to) && typeof v.text === 'string' && !!v.text.trim() && v.text.length <= MAX_TEXT;
  return ID.test(v.to) && (v.open === 0 || v.open === 1);
}

/** An entry as `device` (`{publicKey, secretKey}`) writes it. */
function signEntry(vaultId, device, id, k, fields) {
  const value = { ...fields, by: cleanName(fields.by), from: device.publicKey.toString('hex') };
  return { k, ...value, sig: sign(body(vaultId, id, k, value), device.secretKey).toString('hex') };
}

/** `{id, k, ...fields}` when `raw` is a well-formed entry its device signed, else null. */
const verified = new WeakMap(); // raw value -> {for, out}: values are immutable, so each is checked once (for one vault and id)
function readEntry(vaultId, id, raw) {
  if (!plain(raw)) return null;
  const tag = `${vaultId}/${id}`;
  if (verified.get(raw)?.tag === tag) return verified.get(raw).out;
  let out = null;
  const k = raw.k;
  if (ID.test(id) && FIELDS[k] && Object.keys(raw).length === FIELDS[k].length + 2 && SIG.test(raw.sig) && fieldsOk(k, raw)) {
    const value = Object.fromEntries(FIELDS[k].map((f) => [f, raw[f]]));
    if (verify(Buffer.from(raw.sig, 'hex'), body(vaultId, id, k, value), Buffer.from(raw.from, 'hex'))) out = { id, k, ...value };
  }
  verified.set(raw, { tag, out });
  return out;
}

/**
 * The vault's threads that check out, oldest first: `{id, file, a, q, text, at, by, from, replies,
 * open}`, each reply `{id, text, at, by, from}` oldest first. Replies and states with no thread,
 * and ones that name another note than their thread's, are left out.
 */
function readComments(doc, vaultId, file = null) {
  const read = entries(doc).map(([id, raw]) => readEntry(vaultId, id, raw)).filter(Boolean);
  const threads = new Map(read.filter((e) => e.k === 'c' && (!file || e.file === file)).map((e) => [e.id, { ...e, replies: [], open: true, openAt: 0 }]));
  for (const e of read) {
    const thread = threads.get(e.to);
    if (!thread || thread.file !== e.file) continue;
    if (e.k === 'r') thread.replies.push({ id: e.id, text: e.text, at: e.at, by: e.by, from: e.from });
    else if (e.k === 's' && e.id === stateKey(e.to) && e.at >= thread.openAt) { thread.open = e.open === 1; thread.openAt = e.at; }
  }
  const order = (a, b) => (a.at - b.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return [...threads.values()].map((t) => ({ ...t, replies: t.replies.sort(order) })).sort(order);
}

// --- what arrives ---------------------------------------------------------------------------------

/**
 * Bounds a staged index's comments. New entries must be signed; threads and replies may not change;
 * a state may be replaced by a newer one; one may go only if its writer (`author`) or an
 * administrator removes it — or, for a reply or state, its thread goes in the same update; and in
 * lockdown nothing may change at all.
 */
function validateComments(before, after, { vaultId, locked = false, author = null, isAdmin = false, historical = false, now = Date.now() } = {}) {
  const was = new Map(entries(before)), is = new Map(entries(after));
  if (is.size > ACCEPT_ENTRIES) throw new Error('The shared vault has no room for more comments');
  let bytes = 0;
  for (const [id, value] of is) {
    const size = sizeOf(value);
    if (!ID.test(id) || size > ENTRY_BYTES) throw new Error('Invalid shared comment');
    bytes += size;
    const prior = was.get(id);
    if (prior && JSON.stringify(prior) === JSON.stringify(value)) continue;
    if (locked) throw new Error('The shared vault is locked');
    const entry = readEntry(vaultId, id, value);
    if (!entry) throw new Error('Invalid shared comment');
    if (entry.at > now + AHEAD_MS) throw new Error('A shared comment is dated in the future');
    if (entry.k === 's' && id !== stateKey(entry.to)) throw new Error('Invalid shared comment');
    if (prior) {
      const old = readEntry(vaultId, id, prior);
      if (entry.k !== 's' || !old || old.k !== 's' || entry.at <= old.at) throw new Error('Shared comments cannot be changed');
    }
  }
  if (bytes > ACCEPT_BYTES) throw new Error('The shared vault has no room for more comments');
  for (const [id, value] of was) {
    if (is.has(id)) continue;
    if (locked) throw new Error('The shared vault is locked');
    if (historical || isAdmin) continue;
    const old = readEntry(vaultId, id, value);
    if (!old) continue; // never valid: nothing of anyone's to protect
    const goesWithThread = old.k !== 'c' && !is.has(old.to);
    if (old.from !== author && !goesWithThread) throw new Error('Only the writer of a comment or an administrator can remove it');
  }
}

// --- writing --------------------------------------------------------------------------------------

function clean(text, what) {
  const out = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!out) throw new Error(`Write ${what} first`);
  if (out.length > MAX_TEXT) throw new Error(`A comment can be at most ${MAX_TEXT.toLocaleString('en-US')} characters`);
  return out;
}

function room(doc, extra) {
  const all = entries(doc);
  if (all.length >= MAX_ENTRIES || all.reduce((n, [, v]) => n + sizeOf(v), extra) > TOTAL_BYTES) {
    throw new Error('This vault has no room for more comments — delete some that are settled');
  }
}

function put(doc, vaultId, device, id, k, fields) {
  const value = signEntry(vaultId, device, id, k, fields);
  const size = sizeOf(value);
  if (size > ENTRY_BYTES) throw new Error('This comment is too long');
  if (!doc.getMap(COMMENTS).has(id)) room(doc, size);
  doc.transact(() => doc.getMap(COMMENTS).set(id, value), 'local');
  return readEntry(vaultId, id, value);
}

/** A comment on a passage of `file`; `anchor` is `{s, e, o}` (see above). */
function writeThread(doc, vaultId, device, { id, file, anchor, quote, text, by, at = Date.now() }) {
  if (!ID.test(id) || !FILE_ID.test(file)) throw new Error('Invalid comment');
  const a = JSON.stringify(anchor);
  if (!anchorOk(a)) throw new Error('Select some text to comment on');
  const q = String(quote ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_QUOTE);
  return put(doc, vaultId, device, id, 'c', { file, a, q, text: clean(text, 'a comment'), at, by });
}

function writeReply(doc, vaultId, device, { id, file, to, text, by, at = Date.now() }) {
  const thread = readEntry(vaultId, to, doc.share.has(COMMENTS) ? doc.getMap(COMMENTS).get(to) : null);
  if (!ID.test(id) || thread?.k !== 'c' || thread.file !== file) throw new Error('That comment is gone');
  return put(doc, vaultId, device, id, 'r', { file, to, text: clean(text, 'a reply'), at, by });
}

/** Resolves (`open` false) or reopens a thread. */
function writeState(doc, vaultId, device, { file, to, open, by, at = Date.now() }) {
  const thread = readEntry(vaultId, to, doc.share.has(COMMENTS) ? doc.getMap(COMMENTS).get(to) : null);
  if (thread?.k !== 'c' || thread.file !== file) throw new Error('That comment is gone');
  const id = stateKey(to), prior = readEntry(vaultId, id, doc.getMap(COMMENTS).get(id));
  return put(doc, vaultId, device, id, 's', { file, to, open: open ? 1 : 0, at: Math.max(at, (prior?.at || 0) + 1), by });
}

/** Removes a comment this device wrote (or any, for an administrator) — a thread with its replies and state. */
function removeEntry(doc, vaultId, id, { device, isAdmin = false }) {
  const map = doc.getMap(COMMENTS), me = device.publicKey.toString('hex');
  const target = readEntry(vaultId, id, map.get(id));
  if (!target || target.k === 's') throw new Error('That comment is gone');
  if (target.from !== me && !isAdmin) throw new Error('Only the writer of a comment or an administrator can remove it');
  const gone = [id];
  if (target.k === 'c') for (const [key, raw] of entries(doc)) if (readEntry(vaultId, key, raw)?.to === id) gone.push(key);
  doc.transact(() => { for (const key of gone) map.delete(key); }, 'local');
}

/** Into a permission checkpoint: every entry as it is (each is checked again when read). */
function copyComments(from, to) {
  for (const [id, value] of entries(from)) if (ID.test(id) && plain(value)) to.getMap(COMMENTS).set(id, { ...value });
}

module.exports = { COMMENTS, MAX_TEXT, MAX_ENTRIES, signEntry, readEntry, readComments, validateComments, writeThread, writeReply, writeState, removeEntry, copyComments };
