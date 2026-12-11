'use strict';
/* Credentials and aliases arrive in a member-writable index. Keep a private copy of
 * verified devices, repair tampering, and discard entries only on signed revocation.
 * Verification and mending are scoped to changed keys; file edits do not scan the roster. */
const path = require('node:path');
const { checkCredential, plainCredential, signMember, readMember } = require('./admission');
const { cleanName } = require('./keys');
const { readPrivateJson, writePrivateJson, serialQueue } = require('./privateFile');

const DEVICE = /^[0-9a-f]{64}$/;
const MAX_KNOWN = 10000; // The rotation envelope's device limit.
const MAX_PER_TICKET = 32;
const MAX_ROSTER_BYTES = 16 * 1024 * 1024; // 10k bounded credentials and aliases fit.
const CACHE_SIZE = 8192;

class Roster {
  constructor({ docs, vaultId, adminPublicKey, dir, onProblem = () => {}, grantSet = null, onLearn = () => {} }) {
    Object.assign(this, { docs, vaultId, adminPublicKey, onProblem, onLearn });
    this.file = path.join(dir, 'roster.json');
    this.known = new Map();
    this.checked = new Map();
    this.membersChecked = new Map();
    this.counts = new Map();
    this.removed = new Set();
    this.tickets = new Set();
    this.dirty = new Set();
    this.reported = new Set();
    this.problem = null;
    this.saveTimer = null;
    this.mendTimer = null;
    this.serial = serialQueue();
    this.grantSet = grantSet; // the creator-signed delegation list (grantSet.js) delegated credentials chain to
  }

  async open() {
    const saved = await readPrivateJson(this.file, 'shared-vault members', MAX_ROSTER_BYTES);
    for (const [device, raw] of Object.entries(saved.devices || {})) this.#learn(device, raw?.cred, raw?.member, false);
    this.#changed(new Set([...this.docs.devices.keys(), ...this.docs.members.keys()]));
    this.observe = (event, transaction) => {
      if (transaction.origin !== 'roster') this.#changed(event.keysChanged);
    };
    this.docs.devices.observe(this.observe);
    this.docs.members.observe(this.observe);
    return this;
  }

  #memo(cache, device, raw, max, verify) {
    let json;
    try { json = JSON.stringify(raw); } catch { return null; }
    if (typeof json !== 'string' || json.length > max) return null;
    const prior = cache.get(device);
    if (prior?.json === json) return prior.result;
    const result = verify();
    cache.delete(device);
    if (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value);
    cache.set(device, { json, result });
    return result;
  }

  /** Cryptographic admission; resource policy is checked separately before accepting a peer. */
  admit(device, cred) {
    if (!Buffer.isBuffer(device) || device.length !== 32) return null;
    return this.#memo(this.checked, device.toString('hex'), cred, 1024, () =>
      checkCredential(cred, { vaultId: this.vaultId, adminPublicKey: this.adminPublicKey, device, grantSet: this.grantSet, vouch: this.vouches }));
  }

  /** The authority chain changed: a retired creator device keeps its seat but is no longer the creator. */
  refreshAuthority() {
    this.checked.clear();
    for (const [device, k] of this.known) { const r = this.admit(Buffer.from(device, 'hex'), k.cred); if (r) { k.creator = r.creator; k.retired = r.retired; } }
    this.#saveSoon();
  }

  /** Whether `device` is a member this roster lists and has not removed: any such member may vouch for an invitation. */
  vouches = (device) => { const k = this.known.get(device); return Boolean(k) && !this.isRevoked(device, k.ticket); };

  /**
   * Use a newer creator-signed grant set. Credentials that were waiting for it are re-read, and the
   * memo is cleared because an admission verdict depends on the set. Devices already admitted stay:
   * dropping a grant stops *future* admissions under it; removing a member is a separate, explicit act.
   */
  setGrantSet(set) {
    this.grantSet = set;
    this.checked.clear();
    this.#changed(new Set(this.docs.devices.keys()));
  }

  #member(device, raw) {
    if (typeof raw?.alias !== 'string' || raw.alias.length > 40) return null;
    return this.#memo(this.membersChecked, device, raw, 1024, () => readMember(this.vaultId, Buffer.from(device, 'hex'), raw));
  }

  isRevoked(device, ticket = this.known.get(device)?.ticket) {
    return this.removed.has(device) || Boolean(ticket && this.tickets.has(ticket));
  }

  roomFor(device, admitted) {
    if (this.known.has(device) || admitted.creator) return true;
    const reason = this.known.size >= MAX_KNOWN - 1 ? 'The shared vault has reached its device limit'
      : (this.counts.get(admitted.ticket) || 0) >= MAX_PER_TICKET ? 'This invite has reached its 32-device limit' : null;
    if (!reason) return true;
    if (!this.reported.has(admitted.ticket)) {
      this.reported.add(admitted.ticket);
      this.problem = reason;
      this.onProblem(new Error(reason));
    }
    return false;
  }

  revoke(record) {
    for (const d of record.removed || []) this.removed.add(d);
    for (const t of record.tickets || []) this.tickets.add(t);
    for (const [device, known] of this.known) {
      if (!this.isRevoked(device, known.ticket)) continue;
      this.known.delete(device);
      this.dirty.delete(device);
      if (known.ticket) this.counts.set(known.ticket, this.counts.get(known.ticket) - 1);
    }
    for (const ticket of this.tickets) this.reported.delete(ticket);
    if (!this.reported.size && this.problem?.includes('device limit')) this.problem = null;
    this.#saveSoon();
  }

  remember(device, cred) {
    const hex = device.toString('hex');
    this.#learn(hex, cred, this.docs.members.get(hex), true);
    this.#queueMend(hex);
  }

  entry(device) { return this.known.get(device) || null; }

  list() {
    const out = [];
    for (const [device, k] of this.known) {
      if (!this.isRevoked(device, k.ticket)) out.push({ device, ticket: k.ticket, creator: k.creator,
        alias: cleanName(k.member?.alias), color: k.member?.color ?? 0, lastSeen: k.member?.lastSeen ?? 0 });
    }
    return out;
  }

  announce(device, cred, { alias, color }) {
    const hex = device.publicKey.toString('hex');
    const member = signMember(this.vaultId, device, { alias, color, lastSeen: Date.now() });
    this.#learn(hex, cred, member, true);
    this.docs.index.transact(() => {
      this.docs.devices.set(hex, plainCredential(cred));
      this.docs.members.set(hex, member);
    }, 'local');
  }

  #learn(device, cred, rawMember, save) {
    if (!DEVICE.test(device)) return false;
    let known = this.known.get(device), changed = false;
    // A member who takes over the vault's administration is given a new creator admission, signed by the new
    // authority key; only a current-generation creator admission can replace the one a member joined with.
    if (known && typeof cred?.a === 'string' && cred.a !== known.cred?.a) {
      const next = this.admit(Buffer.from(device, 'hex'), cred);
      if (next?.creator && !this.isRevoked(device, next.ticket)) {
        if (known.ticket) this.counts.set(known.ticket, (this.counts.get(known.ticket) || 1) - 1);
        Object.assign(known, { cred: plainCredential(cred), ...next }); changed = true;
      }
    }
    if (!known) {
      const admitted = this.admit(Buffer.from(device, 'hex'), cred);
      if (!admitted || this.isRevoked(device, admitted.ticket) || !this.roomFor(device, admitted)) return false;
      known = { cred: plainCredential(cred), ...admitted, member: null };
      this.known.set(device, known);
      this.checked.clear(); // a refusal for want of this member (as a voucher) must be read again
      queueMicrotask(() => this.onLearn(device));
      if (known.ticket) this.counts.set(known.ticket, (this.counts.get(known.ticket) || 0) + 1);
      changed = true;
    }
    const member = rawMember && this.#member(device, rawMember);
    if (member && (!known.member || member.lastSeen > known.member.lastSeen)) {
      known.member = { ...member, sig: rawMember.sig };
      changed = true;
    }
    if (changed && save) this.#saveSoon();
    return changed;
  }

  #changed(devices) {
    let learned = false;
    // Whom a member vouches for may be read before the member is: repeat while a pass learns someone.
    for (let pass = 0, again = true; again && pass < 4; pass++) {
      again = false;
      for (const device of devices) {
        const was = this.known.has(device);
        learned = this.#learn(device, this.docs.devices.get(device), this.docs.members.get(device), false) || learned;
        again = again || (!was && this.known.has(device));
        this.#queueMend(device);
      }
    }
    if (learned) this.#saveSoon();
  }

  #stale(device, k) {
    const admitted = this.admit(Buffer.from(device, 'hex'), this.docs.devices.get(device));
    const credential = !admitted || admitted.ticket !== k.ticket || admitted.creator !== k.creator;
    const shown = k.member && this.#member(device, this.docs.members.get(device));
    const member = Boolean(k.member && (!shown || shown.lastSeen < k.member.lastSeen));
    return { credential, member };
  }

  #queueMend(device) {
    const known = this.known.get(device);
    if (!known || this.isRevoked(device, known.ticket)) return;
    const stale = this.#stale(device, known);
    if (!stale.credential && !stale.member) return;
    this.dirty.add(device);
    if (this.mendTimer) return;
    this.mendTimer = setTimeout(() => {
      this.mendTimer = null;
      if (this.docs.closed) return;
      const dirty = [...this.dirty]; this.dirty.clear();
      this.docs.index.transact(() => {
        for (const device of dirty) {
          const k = this.known.get(device);
          if (!k || this.isRevoked(device, k.ticket)) continue;
          const stale = this.#stale(device, k);
          if (stale.credential) this.docs.devices.set(device, { ...k.cred });
          if (stale.member) this.docs.members.set(device, { ...k.member });
        }
      }, 'roster');
    }, 200);
    this.mendTimer.unref?.();
  }

  #saveSoon() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush().catch(error => { this.problem = `Could not save the members list: ${error.message}`; this.onProblem(error); });
    }, 300);
    this.saveTimer.unref?.();
  }

  flush() {
    clearTimeout(this.saveTimer); this.saveTimer = null;
    const devices = {};
    for (const [device, k] of this.known) devices[device] = { cred: { ...k.cred }, member: k.member && { ...k.member } };
    return this.serial(() => writePrivateJson(this.file, { devices }, MAX_ROSTER_BYTES));
  }

  async close() {
    this.docs.devices.unobserve(this.observe);
    this.docs.members.unobserve(this.observe);
    clearTimeout(this.mendTimer);
    await this.flush();
  }
}

module.exports = { Roster, MAX_PER_TICKET, MAX_ROSTER_BYTES };
