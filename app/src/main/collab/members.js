'use strict';
/*
 * Removing someone from a shared vault: a new key, given only to the members who stay.
 *
 * The creator's device (which holds the vault's admin key) makes a new epoch key and signs
 * a record: the vault, the new epoch, every device and every invite ticket ever revoked, a
 * check value of the new key, and the new key sealed to each remaining member's device. The
 * record travels to everyone; each member opens their own box and moves to the new key's
 * topic. Removing a person revokes the ticket they joined with (admission.js), so every
 * device that joined on their link is refused at the door, and none of them has a box.
 *
 * Only the creator decides who loses the key: removal revokes a device or a ticket in the
 * signed record. A device the creator did not know of when it signed — one that joined while
 * the creator was away — gets the record without a box. It is not removed, so whoever it
 * meets next hands it the key (a handoff): sealed to that device, given only after its
 * creator-signed admission is checked and found unrevoked by every record so far, and
 * accepted only if it matches the record's signed check value. A member cannot hand on a key
 * the creator did not make, nor to a device the creator did not admit or has removed.
 * (Earlier, any member could pass the key on to a device in the members list; that list was
 * writable by every member, which is why the handoff checks the credential itself.)
 */
const sodium = require('sodium-native');
const crypto = require('node:crypto');
const keys = require('./keys');

const DEVICE = /^[0-9a-f]{64}$/;
const MAX_DEVICES = 10000;
const MAX_RECORD = 4 * 1024 * 1024;

function keyCheck(key) {
  const out = Buffer.alloc(16);
  sodium.crypto_generichash(out, Buffer.concat([Buffer.from('integra/keycheck/v1'), key]));
  return out.toString('hex');
}

/** The signed record of a rotation, as `{ bytes, sig }`. */
function makeRotation({ vaultId, epoch, key, removed, tickets = [], keep, adminSecretKey, predecessor, ancestors = [], by = null }) {
  const sealed = {};
  for (const device of keep) if (DEVICE.test(device) && !removed.includes(device)) sealed[device] = keys.sealFor(key, Buffer.from(device, 'hex')).toString('base64');
  const record = { v: 2, vaultId, epoch, removed: [...new Set(removed)], tickets: [...new Set(tickets)], check: keyCheck(key), sealed, at: Date.now(),
    ...(predecessor ? { predecessor, ancestors: [...new Set([...ancestors, predecessor])].sort() } : {}), ...(by ? { by } : {}) };
  const bytes = Buffer.from(JSON.stringify(record));
  return { bytes, sig: keys.sign(bytes, adminSecretKey) };
}

/**
 * What goes on the wire: the record and its signature, and — for one member the record has no
 * box for — `handoff`, the same key sealed to them. Older builds read only the first two fields.
 */
function encodeRotation({ bytes, sig }, handoff = null) {
  return Buffer.from(JSON.stringify({ record: bytes.toString('base64'), sig: sig.toString('base64'),
    ...(handoff ? { handoff: handoff.toString('base64') } : {}) }));
}

/**
 * A rotation from the wire, verified against the vault's admin key; anything else throws. A record with `by` was
 * signed by a member's device instead: accepted only when the creator-signed list (`grantSet`) holds a live
 * `administer` grant for that device, and only if it removes nobody in `protect` (the creator, the administrators).
 */
function readRotation(payload, adminPublicKey, vaultId, { grantSet = null, protect = null } = {}) {
  if (!Buffer.isBuffer(payload) || payload.length > MAX_RECORD) throw new Error('Bad rotation');
  let outer;
  try { outer = JSON.parse(payload.toString('utf8')); } catch { throw new Error('Bad rotation'); }
  const bytes = Buffer.from(String(outer?.record || ''), 'base64');
  const sig = Buffer.from(String(outer?.sig || ''), 'base64');
  let record;
  try { record = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('Bad rotation'); }
  if (record && typeof record === 'object' && record.by !== undefined) {
    if (!DEVICE.test(record.by) || !keys.verify(sig, bytes, Buffer.from(record.by, 'hex'))) throw new Error('A key change not signed by the vault’s creator');
    if (!managerOf(grantSet, vaultId, adminPublicKey, record.by)) throw new Error('A key change signed by a device with no authority to remove members');
    if (protect && Array.isArray(record.removed) && record.removed.some((d) => protect.has(d))) throw new Error('An administrator cannot remove the vault’s creator or another administrator');
  } else if (require('./authorityChain').verifyFor(adminPublicKey, 'rotation', record?.epoch, sig, bytes) < 0) throw new Error('A key change not signed by the vault’s creator');
  if (record.v !== 2 || record.vaultId !== vaultId || !Number.isSafeInteger(record.epoch) || record.epoch < 1 || record.epoch > 0xffffffff) throw new Error('Bad rotation');
  for (const list of [record.removed, record.tickets]) {
    if (!Array.isArray(list) || list.length > MAX_DEVICES || !list.every((d) => DEVICE.test(d))) throw new Error('Bad rotation');
  }
  if (!record.sealed || typeof record.sealed !== 'object' || Object.keys(record.sealed).length > MAX_DEVICES) throw new Error('Bad rotation');
  if (typeof record.check !== 'string' || !/^[0-9a-f]{32}$/.test(record.check)) throw new Error('Bad rotation');
  if (record.predecessor !== undefined && (!/^[0-9a-f]{64}$/.test(record.predecessor)
    || !Array.isArray(record.ancestors) || record.ancestors.length > MAX_DEVICES
    || !record.ancestors.every(h => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h))
    || !record.ancestors.includes(record.predecessor))) throw new Error('Bad rotation lineage');
  const handoff = typeof outer.handoff === 'string' && outer.handoff.length <= 256 ? outer.handoff : null;
  return { record, bytes, sig, handoff };
}

/** The new key, if this device was given one — in the record, or handed on — matching the signed check. */
function openRotation({ record, handoff = null }, device) {
  for (const box of [record.sealed[device.publicKey.toString('hex')], handoff]) {
    if (typeof box !== 'string') continue;
    const key = keys.openSealed(Buffer.from(box, 'base64'), device);
    if (key && keyCheck(key) === record.check) return key;
  }
  return null;
}

/** Whether the record already gives `deviceHex` a box. */
const hasBox = ({ record }, deviceHex) => typeof record.sealed[deviceHex] === 'string';

/** Whether the creator-signed list holds a live `administer` grant, signed by `device` itself. */
function managerOf(grantSet, vaultId, adminPublicKey, device) {
  const set = require('./grantSet').verifySet(grantSet, { vaultId, publicKey: adminPublicKey });
  const row = set?.grants.find((g) => g.device === device && g.kind === 'administer');
  return Boolean(row && require('./grants').verify(row, { vaultId, publicKey: Buffer.from(device, 'hex') }));
}

const rotationId = parsed => crypto.createHash('sha256').update(parsed.bytes).digest('hex');
const keyIdentity = (epoch, key) => crypto.createHash('sha256').update(`integra/epoch/${epoch}/${keyCheck(key)}`).digest('hex');

module.exports = { rotationId, keyIdentity, makeRotation, encodeRotation, readRotation, openRotation, hasBox, keyCheck, MAX_RECORD };
