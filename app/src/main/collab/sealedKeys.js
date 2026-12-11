'use strict';
/*
 * One sealed-key mechanism (plan 03 §5.3) for everything in a shared vault that only some devices may read:
 * groups (groups.js), private conversations (dms.js), and later folder areas and shared mailboxes. A scope has a
 * key per epoch; its signed-off check value says which key is right. The key reaches a device only sealed to it,
 * in a map of boxes:
 *
 *   <root>   `<scope 32 hex>:<epoch>:<to device>:<from device>`   { box }
 *
 * A box is written by the device it names as giver and never changed; it opens only to its device and counts only
 * if what it holds matches the check. Whoever holds a key hands it on to the devices that should have it (`give`),
 * so a new device gets it from whoever is online.
 */
const sodium = require('sodium-native');
const { sealFor, openSealed } = require('./keys');

const KEY_ID = /^([0-9a-f]{32}):(\d{1,2}):([0-9a-f]{64}):([0-9a-f]{64})$/;
const plainMap = (v) => v && typeof v === 'object' && !Array.isArray(v);
const wellFormedBox = (raw) => plainMap(raw) && Object.keys(raw).length === 1 && typeof raw.box === 'string' && raw.box.length <= 160 && /^[A-Za-z0-9+/]+=*$/.test(raw.box);

/** The boxes kept under `root`; `label` makes check values of one kind of scope differ from another's. */
function sealedKeys(root, label, { maxBoxes = 20000 } = {}) {
  const entries = (doc) => (doc.share.has(root) ? [...doc.getMap(root).entries()] : []);

  function check(key) {
    const out = Buffer.alloc(16);
    sodium.crypto_generichash(out, Buffer.concat([Buffer.from(label), key]));
    return out.toString('hex');
  }

  /** This device's key for a scope's epoch, when a box it can open matches `checkValue`; else null. */
  function open(doc, scopeId, epoch, checkValue, device) {
    if (!checkValue) return null;
    const prefix = `${scopeId}:${epoch}:${device.publicKey.toString('hex')}:`;
    for (const [k, raw] of entries(doc)) {
      if (!k.startsWith(prefix) || !wellFormedBox(raw)) continue;
      const key = openSealed(Buffer.from(raw.box, 'base64'), device);
      if (key && key.length === 32 && check(key) === checkValue) return key;
    }
    return null;
  }

  const has = (doc, scopeId, epoch, to) => entries(doc).some(([k]) => k.startsWith(`${scopeId}:${epoch}:${to}:`));

  /** Seals `key` to each of `devices` (hex) without a box for that epoch, as `giver`. Inside a transaction. */
  function give(doc, scopeId, epoch, key, devices, giver) {
    const map = doc.getMap(root);
    let given = 0;
    for (const to of devices) {
      if (has(doc, scopeId, epoch, to) || map.size >= maxBoxes) continue;
      map.set(`${scopeId}:${epoch}:${to}:${giver}`, { box: sealFor(key, Buffer.from(to, 'hex')).toString('base64') });
      given += 1;
    }
    return given;
  }

  /** The devices of `devices` that have no box for a scope's epoch. */
  const missing = (doc, scopeId, epoch, devices) => devices.filter((to) => !has(doc, scopeId, epoch, to));

  /**
   * Bounds a staged index's boxes: well formed, never changed, added only by their giver (and `mayGive(scope,
   * to, from)` when given), twice `maxBoxes` at most. A box may be removed when `mayRemove(scope)` is true (a string is the refusal). Nothing
   * changes in lockdown.
   */
  function validate(before, after, { author, locked = false, historical = false, mayGive = () => true, mayRemove = () => false } = {}) {
    const was = new Map(entries(before)), is = entries(after);
    if (is.length > 2 * maxBoxes) throw new Error('Too many sealed keys');
    for (const [k, raw] of is) {
      const m = KEY_ID.exec(k);
      if (!m || !wellFormedBox(raw)) throw new Error('Invalid sealed key');
      if (was.has(k)) {
        if (JSON.stringify(was.get(k)) !== JSON.stringify(raw)) throw new Error('Sealed keys cannot be changed');
        continue;
      }
      if (historical) continue;
      if (locked) throw new Error('The shared vault is locked');
      if (m[4] !== author) throw new Error('A sealed key can be handed on only by its giver');
      if (!mayGive(m[1], m[3], m[4])) throw new Error('That device may not be given this key');
    }
    const kept = new Set(is.map(([k]) => k));
    for (const k of was.keys()) {
      if (kept.has(k) || historical) continue;
      if (locked) throw new Error('The shared vault is locked');
      const ok = mayRemove(k.slice(0, 32));
      if (ok !== true) throw new Error(typeof ok === 'string' ? ok : 'This sealed key cannot be taken away');
    }
  }

  /** The boxes into a fresh index (a permission checkpoint). */
  function copy(from, to) {
    for (const [k, raw] of entries(from)) if (KEY_ID.test(k) && wellFormedBox(raw)) to.getMap(root).set(k, { box: raw.box });
  }

  return { root, maxBoxes, entries, check, open, has, give, missing, validate, copy };
}

module.exports = { sealedKeys, KEY_ID };
