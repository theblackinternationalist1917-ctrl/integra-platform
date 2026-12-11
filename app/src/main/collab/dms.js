'use strict';
/*
 * Private conversations in a shared vault (plan 03 §5.3): any member with any members. Their people are fixed when
 * the conversation is made, so adding someone makes a new conversation and earlier messages never reach a newcomer.
 * Only the conversation's own devices hold its key; administrators do not (D9). Every member's computer relays and
 * checks the conversation, and can open none of it.
 *
 *   dms      `<32 hex>`   { people, since, by, check }   made by device `by`, whose person is one of `people`
 *   dmKeys   sealed boxes (sealedKeys.js), given only by and to the conversation's devices
 *   dmChat   messages (groupChat.js `sealedChat`), written only by the conversation's devices; may carry rings
 */
const crypto = require('node:crypto');
const Y = require('yjs');
const { sealedKeys } = require('./sealedKeys');
const { sealedChat } = require('./groupChat');
const { personOf } = require('./groups');

const ROOT = 'dms';
const ID = /^[0-9a-f]{32}$/;
const PERSON = /^(creator|[0-9a-f]{64})$/;
const DEVICE = /^[0-9a-f]{64}$/;
const MAX_DMS = 2000;
const MAX_PEOPLE = 32;
const boxes = sealedKeys('dmKeys', 'integra/dmkey/v1', { maxBoxes: 40000 });
const chat = sealedChat({ ROOT: 'dmChat', LABEL: 'integra/dmchat/v1', VOICE_LABEL: 'integra/dmchat/voice/v1', MAX_MESSAGES: 1000, GROUP_BYTES: 4 * 1024 * 1024, rings: true });

const entries = (doc) => (doc.share.has(ROOT) ? [...doc.getMap(ROOT).entries()] : []);
const wellFormed = (raw) => raw && typeof raw === 'object' && !Array.isArray(raw) && !(raw instanceof Y.AbstractType)
  && Object.keys(raw).length === 4 && Array.isArray(raw.people) && raw.people.length >= 2 && raw.people.length <= MAX_PEOPLE
  && raw.people.every((p) => typeof p === 'string' && PERSON.test(p)) && JSON.stringify(raw.people) === JSON.stringify([...new Set(raw.people)].sort())
  && Number.isSafeInteger(raw.since) && raw.since > 0 && typeof raw.by === 'string' && DEVICE.test(raw.by) && typeof raw.check === 'string' && /^[0-9a-f]{32}$/.test(raw.check);

/** Every well-formed conversation: `[{id, people, since, by, check}]`. */
const readDms = (doc) => entries(doc).filter(([id, raw]) => ID.test(id) && wellFormed(raw)).map(([id, raw]) => ({ id, ...raw, people: [...raw.people] }));

/** The devices of a conversation's people, from the roster rows `members`. */
const devicesOf = (conv, members) => members.filter((m) => conv.people.includes(personOf(m))).map((m) => m.device);

const openKey = (doc, conv, device) => boxes.open(doc, conv.id, 0, conv.check, device);

/**
 * Bounds a staged index's conversations, keys and messages. `personOf(device)` is that device's person in the
 * vault, or null. Conversations are never changed or removed; boxes and messages only by the conversation's devices.
 */
function validateDms(before, after, { vaultId, author, locked = false, historical = false, personOf: person = () => null, now = Date.now() } = {}) {
  const was = new Map(entries(before)), is = new Map(entries(after));
  if (is.size > 2 * MAX_DMS) throw new Error('This shared vault has too many private conversations');
  for (const [id, raw] of is) {
    if (!ID.test(id) || !wellFormed(raw)) throw new Error('Invalid private conversation');
    if (was.has(id)) { if (JSON.stringify(was.get(id)) !== JSON.stringify(raw)) throw new Error('Private conversations cannot be changed'); continue; }
    if (historical) continue;
    if (locked) throw new Error('The shared vault is locked');
    if (raw.by !== author || !raw.people.includes(person(author))) throw new Error('A private conversation is started by one of its people');
  }
  if (!historical && [...was.keys()].some((id) => !is.has(id))) throw new Error('Private conversations cannot be removed');
  const inConv = (conv, device) => { const c = is.get(conv); return Boolean(c && c.people.includes(person(device))); };
  boxes.validate(before, after, { author, locked, historical, mayGive: (conv, to, from) => inConv(conv, to) && inConv(conv, from) });
  chat.validateGroupChat(before, after, { vaultId, locked, historical, groups: new Set(is.keys()), mayWrite: inConv, now });
}

/**
 * Starts a conversation between `people` (this device's person among them), or returns the one they already
 * have. Seals the new key to every device of its people that this computer knows. Returns its id.
 */
function startDm(doc, { people, device, members, now = Date.now() }) {
  const me = device.publicKey.toString('hex');
  const mine = personOf(members.find((m) => m.device === me) || {});
  if (!mine) throw new Error('This computer is not a member of the vault yet');
  const sorted = [...new Set([mine, ...people])].sort();
  if (sorted.length < 2 || sorted.length > MAX_PEOPLE || !sorted.every((p) => PERSON.test(p))) throw new Error('Choose who to write to');
  const existing = readDms(doc).find((c) => JSON.stringify(c.people) === JSON.stringify(sorted));
  if (existing) return existing.id;
  if (entries(doc).length >= MAX_DMS) throw new Error('This shared vault has too many private conversations');
  const id = crypto.randomBytes(16).toString('hex'), key = crypto.randomBytes(32);
  const conv = { people: sorted, since: now, by: me, check: boxes.check(key) };
  doc.transact(() => {
    doc.getMap(ROOT).set(id, conv);
    boxes.give(doc, id, 0, key, [...new Set([me, ...devicesOf(conv, members)])], me);
  }, 'local');
  key.fill(0);
  return id;
}

/** Hands each of this device's conversation keys to that conversation's devices that lack one. Returns how many. */
function heal(doc, { device, members }) {
  const me = device.publicKey.toString('hex'), mine = personOf(members.find((m) => m.device === me) || {});
  const work = [];
  for (const conv of readDms(doc)) {
    if (!conv.people.includes(mine)) continue;
    const missing = boxes.missing(doc, conv.id, 0, devicesOf(conv, members));
    if (!missing.length) continue;
    const key = openKey(doc, conv, device);
    if (key) work.push([conv, key, missing]);
  }
  if (!work.length) return 0;
  let given = 0;
  doc.transact(() => { for (const [conv, key, missing] of work) given += boxes.give(doc, conv.id, 0, key, missing, me); }, 'local');
  return given;
}

/** Conversations, their keys and messages into a fresh index (a permission checkpoint). */
function copyDms(from, to) {
  for (const [id, raw] of entries(from)) if (ID.test(id) && wellFormed(raw)) to.getMap(ROOT).set(id, { ...raw, people: [...raw.people] });
  boxes.copy(from, to);
  chat.copyGroupChat(from, to);
}

module.exports = { ROOT, readDms, devicesOf, openKey, validateDms, startDm, heal, copyDms, chat, MAX_PEOPLE };
