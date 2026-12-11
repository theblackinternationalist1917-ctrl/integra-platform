'use strict';
/*
 * Each group's own chat (groups.js): one more map in the index document, beside the vault's chat
 * (chat.js), whose rules it follows — signed by the device that wrote it, never changed, the
 * newest kept and only the oldest removed to make room, frozen in lockdown — with one difference:
 * the words are sealed with the group's key, so every member's computer relays and checks a group's
 * messages, and only the group (and the vault's administrators) can read them.
 *
 *   groupChat   `<32 hex>`   { g, e, n, c, at, from, sig }
 *
 * `g` the group, `e` the epoch of its key, `n` the nonce and `c` the sealed `{text, by}`.
 *
 * `sealedChat(options)` makes the same chat for another kind of scope: private conversations (dms.js) keep theirs
 * in `dmChat`, with their own labels and limits, and may carry call rings (`{ring: {call, until}}`, `{declined}`).
 */
const Y = require('yjs');
const { readVoice, requireVoice } = require('./voice');
const sodium = require('sodium-native');
const { sign, verify, cleanName } = require('./keys');

const ID = /^[0-9a-f]{32}$/;
const DEVICE = /^[0-9a-f]{64}$/;
const SIG = /^[0-9a-f]{128}$/;
const B64 = /^[A-Za-z0-9+/]+=*$/;
const MAX_TEXT = 4000;
const ENTRY_BYTES = 512 * 1024;
const CALL = /^[0-9a-f]{32}$/;
/** Twice a writer's limits, and SLACK for removals — as chat.js explains. */
const SLACK = 50;
/** Messages for groups that are gone (written while it was being deleted): a few, cleared by the next writer. */
const MAX_ORPHANS = 200;
const AHEAD_MS = 24 * 60 * 60 * 1000;

function sealedChat({ ROOT, LABEL, VOICE_LABEL, MAX_MESSAGES, GROUP_BYTES, rings = false }) {

  const entries = (doc) => (doc.share.has(ROOT) ? [...doc.getMap(ROOT).entries()] : []);
  const body = (vaultId, id, v) => Buffer.from(JSON.stringify([v.voice ? VOICE_LABEL : LABEL, vaultId, id, v.g, v.e, v.n, v.c, v.at, v.from]));
  const older = ([a, x], [b, y]) => (x.at - y.at) || (a < b ? -1 : a > b ? 1 : 0);

  function sizeOf(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof Y.AbstractType) throw new Error('Invalid group message');
    return Buffer.byteLength(JSON.stringify(value));
  }

  /** `{id, g, e, n, c, at, from}` when `raw` is well formed and signed by its device, else null. */
  const verified = new WeakMap();
  function readSigned(vaultId, id, raw) {
    if (!raw || typeof raw !== 'object') return null;
    const cached=verified.get(raw);
    if(cached?.vaultId===vaultId&&cached?.id===id)return cached.out;
    let out = null;
    if (ID.test(id) && Object.keys(raw).length === (raw.voice ? 8 : 7) && (!raw.voice || raw.voice === true) && ID.test(raw.g) && Number.isSafeInteger(raw.e) && raw.e >= 0 && raw.e < 64
      && typeof raw.n === 'string' && raw.n.length === 32 && B64.test(raw.n) && typeof raw.c === 'string' && raw.c.length <= ENTRY_BYTES && B64.test(raw.c)
      && Number.isSafeInteger(raw.at) && raw.at > 0 && DEVICE.test(raw.from) && SIG.test(raw.sig)) {
      const value = { g: raw.g, e: raw.e, n: raw.n, c: raw.c, at: raw.at, from: raw.from, ...(raw.voice ? {voice:true} : {}) };
      if (verify(Buffer.from(raw.sig, 'hex'), body(vaultId, id, value), Buffer.from(raw.from, 'hex'))) out = { id, ...value };
    }
    verified.set(raw, {vaultId,id,out});
    return out;
  }

  function seal(key, plain) {
    const nonce = Buffer.alloc(sodium.crypto_secretbox_NONCEBYTES);
    sodium.randombytes_buf(nonce);
    const out = Buffer.alloc(plain.length + sodium.crypto_secretbox_MACBYTES);
    sodium.crypto_secretbox_easy(out, plain, nonce, key);
    return { n: nonce.toString('base64'), c: out.toString('base64') };
  }

  function unseal(key, n, c) {
    const nonce = Buffer.from(n, 'base64'), box = Buffer.from(c, 'base64');
    if (nonce.length !== sodium.crypto_secretbox_NONCEBYTES || box.length <= sodium.crypto_secretbox_MACBYTES) return null;
    const out = Buffer.alloc(box.length - sodium.crypto_secretbox_MACBYTES);
    if (!sodium.crypto_secretbox_open_easy(out, box, nonce, key)) return null;
    try {
      const v = JSON.parse(out.toString('utf8'));
      const ring = rings && readRing(v);
      return typeof v?.text === 'string' && (v.text.trim() || readVoice(v.voice) || ring) && (!v.voice || readVoice(v.voice)) && v.text.length <= MAX_TEXT && typeof v.by === 'string' ? { text: v.text, by: cleanName(v.by), ...(v.voice ? {voice:readVoice(v.voice)} : {}), ...(ring || {}) } : null;
    } catch { return null; }
  }

  // --- what arrives ---------------------------------------------------------------------------------

  /**
   * Bounds a staged index's group chats. `groups` is the set of group ids in the staged index;
   * `isAdmin` whether the update's author is an administrator (who deletes a group with its messages).
   */
  function validateGroupChat(before, after, { vaultId, groups = new Set(), isAdmin = false, locked = false, now = Date.now(), historical = false, mayWrite = () => true } = {}) {
    const was = new Map(entries(before)), is = entries(after);
    const count = new Map(), bytes = new Map();
    let orphans = 0;
    for (const [id, value] of is) {
      const size = sizeOf(value);
      if (!ID.test(id) || size > ENTRY_BYTES) throw new Error('Invalid group message');
      if (was.has(id)) {
        if (JSON.stringify(was.get(id)) !== JSON.stringify(value)) throw new Error('Group messages cannot be changed');
      } else {
        const m = readSigned(vaultId, id, value);
        if (!m) throw new Error('Invalid group message');
        if (m.at > now + AHEAD_MS) throw new Error('A group message is dated in the future');
        if (!historical && !mayWrite(m.g, m.from)) throw new Error('That device may not write here');
      }
      const g = value.g;
      if (!groups.has(g) && ++orphans > 2 * MAX_ORPHANS) throw new Error('Too many messages for deleted groups');
      count.set(g, (count.get(g) || 0) + 1);
      bytes.set(g, (bytes.get(g) || 0) + size);
      if (count.get(g) > 2 * MAX_MESSAGES || bytes.get(g) > 2 * GROUP_BYTES) throw new Error('This group’s chat is full');
    }
    const kept = new Set(is.map(([id]) => id));
    const gone = [...was].filter(([id]) => !kept.has(id));
    if (!gone.length) { if (locked && !historical && is.length !== was.size) throw new Error('The shared vault is locked'); return; }
    if (locked && !historical) throw new Error('The shared vault is locked');
    if (isAdmin || historical) return;
    const byGroup = new Map();
    for (const entry of gone) {
      const g = entry[1]?.g;
      if (!groups.has(g)) continue; // its group is gone: anyone may clear it
      if (!byGroup.has(g)) byGroup.set(g, []);
      byGroup.get(g).push(entry);
    }
    for (const [g, list] of byGroup) {
      const oldest = new Set([...was].filter(([, v]) => v?.g === g).sort(older).slice(0, list.length + SLACK).map(([id]) => id));
      if (list.some(([id]) => !oldest.has(id))) throw new Error('Only the oldest group messages can be removed');
      if ((count.get(g) || 0) < MAX_MESSAGES - SLACK && (bytes.get(g) || 0) < GROUP_BYTES - GROUP_BYTES / 4) throw new Error('Group messages are removed only to make room for new ones');
    }
  }

  // --- reading and writing ----------------------------------------------------------------------------

  /**
   * A group's messages that check out and open, oldest first: `{id, text, by, at, from, e}`.
   * `keyFor(e)` gives this computer's key for an epoch, or null.
   */
  function readGroupChat(doc, vaultId, groupId, keyFor) {
    const keys = new Map(), out = [];
    for (const [id, raw] of entries(doc).filter(([, v]) => v?.g === groupId).sort(older)) {
      const m = readSigned(vaultId, id, raw);
      if (!m) continue;
      if (!keys.has(m.e)) keys.set(m.e, keyFor(m.e));
      const key = keys.get(m.e), words = key && unseal(key, m.n, m.c);
      if (words) out.push({ id, text: words.text, ...(words.voice ? {voice:words.voice} : {}), ...(words.ring ? { ring: words.ring } : {}), ...(words.declined ? { declined: words.declined } : {}), by: words.by, at: m.at, from: m.from, e: m.e });
    }
    return out;
  }

  /** Adds a message to a group, removing that group's oldest first when full, and messages of deleted groups. */
  function writeGroupMessage(doc, vaultId, device, { id, groupId, epoch, key, text, by, voice, ring = null, declined = null, groups, at = Date.now() }) {
    if (!ID.test(id) || !ID.test(groupId)) throw new Error('Invalid group message');
    if(doc.share.has(ROOT)&&doc.getMap(ROOT).has(id))throw new Error('Message already exists');
    const clean = String(text ?? '').replace(/\r\n?/g, '\n').trim();
    const call = rings ? readRing({ ring, declined }) : null;
    if (!clean && !voice && !call) throw new Error('Write a message first');
    if (clean.length > MAX_TEXT) throw new Error(`A message can be at most ${MAX_TEXT.toLocaleString('en-US')} characters`);
    const value = { ...(voice ? {voice:true} : {}), g: groupId, e: epoch, ...seal(key, Buffer.from(JSON.stringify({ text: clean, by: cleanName(by), ...(voice ? {voice:requireVoice(voice)} : {}), ...(call || {}) }))), at, from: device.publicKey.toString('hex') };
    value.sig = sign(body(vaultId, id, value), device.secretKey).toString('hex');
    const size = sizeOf(value);
    if (size > ENTRY_BYTES) throw new Error('This message is too long');
    const all = entries(doc);
    const mine = all.filter(([, v]) => v?.g === groupId).sort(older);
    const orphans = all.filter(([, v]) => !groups.has(v?.g)).map(([k]) => k);
    let n = mine.length + 1, total = size + mine.reduce((s, [, v]) => s + sizeOf(v), 0);
    const drop = [];
    while (n > MAX_MESSAGES || total > GROUP_BYTES) {
      const [k, v] = mine[drop.length];
      drop.push(k); n -= 1; total -= sizeOf(v);
    }
    const map = doc.getMap(ROOT);
    doc.transact(() => {
      for (const k of [...drop, ...orphans]) map.delete(k);
      map.set(id, value);
    }, 'local');
    return id;
  }

  /** Removes every message of a group (an administrator deleting it; inside groups.deleteGroup's change). */
  function deleteGroupChat(doc, groupId) {
    for (const [k, v] of entries(doc)) if (v?.g === groupId) doc.getMap(ROOT).delete(k);
  }

  /** The group chats into a fresh index (a permission checkpoint). */
  function copyGroupChat(from, to) {
    for (const [id, value] of entries(from)) {
      if (ID.test(id) && value && typeof value === 'object' && !(value instanceof Y.AbstractType)) to.getMap(ROOT).set(id, { ...value });
    }
  }

  return { ROOT, MAX_TEXT, MAX_MESSAGES, validateGroupChat, readGroupChat, writeGroupMessage, deleteGroupChat, copyGroupChat };
}

/** A ring `{ring: {call, until}}` or a declined ring `{declined: call}`, cleaned, or null. */
function readRing(v) {
  if (v?.ring && CALL.test(v.ring.call) && Number.isSafeInteger(v.ring.until)) return { ring: { call: v.ring.call, until: v.ring.until } };
  if (typeof v?.declined === 'string' && CALL.test(v.declined)) return { declined: v.declined };
  return null;
}

module.exports = { ...sealedChat({ ROOT: 'groupChat', LABEL: 'integra/groupchat/v1', VOICE_LABEL: 'integra/groupchat/voice/v1', MAX_MESSAGES: 500, GROUP_BYTES: 4 * 1024 * 1024 }), sealedChat };
