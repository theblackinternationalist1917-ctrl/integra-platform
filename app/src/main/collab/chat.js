'use strict';
/*
 * A shared vault's chat: one more map in its index document, so messages travel the way its plans
 * and reminders do (agenda.js) — encrypted, relayed by whoever is online, checked by every member,
 * frozen in lockdown, and kept on each computer while Integra is closed.
 *
 *   chat   `<32 hex>`   { text, at, by, from, sig }
 *
 * Each message is signed by the device that wrote it (`from`), over the vault, its id and its
 * fields, so it says who wrote it however it arrived: relayed, in an administrator's snapshot, or
 * copied into a permission checkpoint. A message never changes once written. The chat holds the
 * newest MAX_MESSAGES; whoever adds one past that removes the oldest, and nothing else may be removed.
 */
const Y = require('yjs');
const { readVoice, requireVoice } = require('./voice');
const { sign, verify, cleanName } = require('./keys');

const CHAT = 'chat';
const ID = /^[0-9a-f]{32}$/;
const DEVICE = /^[0-9a-f]{64}$/;
const SIG = /^[0-9a-f]{128}$/;
const LABEL = 'integra/chat/v1';
const MAX_TEXT = 4000;
const MAX_MESSAGES = 1000;
const ENTRY_BYTES = 384 * 1024;
const CHAT_BYTES = 4 * 1024 * 1024;
/**
 * What an arriving update may leave, checked against this computer's copy: twice what a writer
 * keeps. Two members who post at once to a full chat each remove the same oldest message and add
 * their own, so together they leave one more than either kept. Checked at the writer's limit,
 * each would refuse the other's message, and every later change from them after it — the vault
 * would stop syncing between them. The next message written trims back to the limit.
 */
const ACCEPT_MESSAGES = 2 * MAX_MESSAGES;
const ACCEPT_BYTES = 2 * CHAT_BYTES;
/**
 * The same allowance for removals. A writer removes the oldest messages it has, to make room, and
 * this computer's copy may differ from the writer's by a few messages not yet passed on. So a
 * removal is taken if what goes is among the oldest here (give or take SLACK), and what stays
 * is near full: no member can empty the chat or pick out recent messages to remove.
 */
const SLACK = 100;
const SLACK_BYTES = CHAT_BYTES / 4;
/** How far ahead of this computer's clock a message's time may be: a message far in the future would never be the oldest. */
const AHEAD_MS = 24 * 60 * 60 * 1000;

const entries = (doc) => (doc.share.has(CHAT) ? [...doc.getMap(CHAT).entries()] : []);
const body = (vaultId, id, v) => Buffer.from(JSON.stringify(v.voice
  ? ['integra/chat/voice/v1',vaultId,id,v.from,v.at,v.by,v.text,v.voice]
  : [LABEL,vaultId,id,v.from,v.at,v.by,v.text]));
const older = ([a, x], [b, y]) => (x.at - y.at) || (a < b ? -1 : a > b ? 1 : 0);

function sizeOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof Y.AbstractType) throw new Error('Invalid shared chat message');
  return Buffer.byteLength(JSON.stringify(value));
}

/** A message as written by `device` (`{publicKey, secretKey}`). */
function signMessage(vaultId, device, { id, text, at, by, voice }) {
  const value = { text, at, by: cleanName(by), from: device.publicKey.toString('hex'), ...(voice ? {voice:requireVoice(voice)} : {}) };
  return { ...value, sig: sign(body(vaultId, id, value), device.secretKey).toString('hex') };
}

/** `{id, text, at, by, from}` when `raw` is a well-formed message its device signed, else null. */
const verified = new WeakMap(); // raw value -> result: values are immutable, so each is checked once
function readMessage(vaultId, id, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const cached=verified.get(raw);
  if(cached?.vaultId===vaultId&&cached?.id===id)return cached.out;
  let out = null;
  if (ID.test(id) && Object.keys(raw).length === (raw.voice ? 6 : 5) && (!raw.voice || readVoice(raw.voice)) && typeof raw.text === 'string' && (raw.text.trim() || raw.voice) && raw.text.length <= MAX_TEXT
    && Number.isSafeInteger(raw.at) && raw.at > 0 && typeof raw.by === 'string' && raw.by === cleanName(raw.by)
    && DEVICE.test(raw.from) && SIG.test(raw.sig)) {
    const value = { text: raw.text, at: raw.at, by: raw.by, from: raw.from, ...(raw.voice ? {voice:readVoice(raw.voice)} : {}) };
    if (verify(Buffer.from(raw.sig, 'hex'), body(vaultId, id, value), Buffer.from(raw.from, 'hex'))) out = { id, ...value };
  }
  verified.set(raw, {vaultId,id,out});
  return out;
}

/** Every message that checks out, oldest first. */
function readChat(doc, vaultId) {
  return entries(doc).sort(older).map(([id, raw]) => readMessage(vaultId, id, raw)).filter(Boolean);
}

// --- what arrives ---------------------------------------------------------------------------------

/**
 * Bounds a staged index's chat. New messages must be signed; old ones may not change; the only
 * ones that may go are the oldest; and in lockdown nothing may change at all.
 */
function validateChat(before, after, { vaultId, locked = false, now = Date.now() } = {}) {
  const was = new Map(entries(before)), is = entries(after);
  if (is.length > ACCEPT_MESSAGES) throw new Error('The shared chat is full');
  let bytes = 0;
  for (const [id, value] of is) {
    const size = sizeOf(value);
    if (!ID.test(id) || size > ENTRY_BYTES) throw new Error('Invalid shared chat message');
    bytes += size;
    if (was.has(id)) {
      if (JSON.stringify(was.get(id)) !== JSON.stringify(value)) throw new Error('Shared chat messages cannot be changed');
    } else {
      const message = readMessage(vaultId, id, value);
      if (!message) throw new Error('Invalid shared chat message');
      if (message.at > now + AHEAD_MS) throw new Error('A shared chat message is dated in the future');
    }
  }
  if (bytes > ACCEPT_BYTES) throw new Error('The shared chat is full');
  const kept = new Set(is.map(([id]) => id));
  const gone = [...was].filter(([id]) => !kept.has(id));
  if (gone.length && locked) throw new Error('The shared vault is locked');
  if (gone.length) {
    const oldest = new Set([...was].sort(older).slice(0, gone.length + SLACK).map(([id]) => id));
    if (gone.some(([id]) => !oldest.has(id))) throw new Error('Only the oldest chat messages can be removed');
    if (is.length < MAX_MESSAGES - SLACK && bytes < CHAT_BYTES - SLACK_BYTES) throw new Error('Chat messages are removed only to make room for new ones');
  }
  if (locked && is.length !== was.size) throw new Error('The shared vault is locked');
}

// --- writing --------------------------------------------------------------------------------------

/** Adds a message, removing the oldest first if the chat is full. Returns the message as read. */
function writeMessage(doc, vaultId, device, { id, text, by, voice, at = Date.now() }) {
  if (!ID.test(id)) throw new Error('Invalid chat message');
  const clean = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!clean && !voice) throw new Error('Write a message first');
  if (clean.length > MAX_TEXT) throw new Error(`A message can be at most ${MAX_TEXT.toLocaleString('en-US')} characters`);
  const value = signMessage(vaultId, device, { id, text: clean, at, by, voice });
  const size = sizeOf(value);
  if (size > ENTRY_BYTES) throw new Error('This message is too long');
  const map = doc.getMap(CHAT);
  if(map.has(id)) { if(JSON.stringify(map.get(id))===JSON.stringify(value))return readMessage(vaultId,id,map.get(id)); throw new Error('Message already exists'); }
  const oldest = entries(doc).sort(older);
  let count = oldest.length + 1, bytes = size + oldest.reduce((n, [, v]) => n + sizeOf(v), 0);
  const drop = [];
  while (count > MAX_MESSAGES || bytes > CHAT_BYTES) {
    const [key, v] = oldest[drop.length];
    drop.push(key); count -= 1; bytes -= sizeOf(v);
  }
  doc.transact(() => {
    for (const key of drop) map.delete(key);
    map.set(id, value);
  }, 'local');
  return readMessage(vaultId, id, value);
}

/** The chat into a fresh index (a permission checkpoint), so a policy change keeps it. */
function copyChat(from, to) {
  for (const [id, value] of entries(from)) {
    if (ID.test(id) && value && typeof value === 'object' && !(value instanceof Y.AbstractType)) to.getMap(CHAT).set(id, value);
  }
}

module.exports = { CHAT, MAX_TEXT, MAX_MESSAGES, signMessage, readMessage, readChat, validateChat, writeMessage, copyChat };
