'use strict';
// Permission authority is outside the member-writable CRDT. Concurrent administrator
// decisions freeze writing until an administrator explicitly acknowledges both decisions.
const crypto = require('node:crypto');
const keys = require('./keys');
const { checkCredential, plainCredential } = require('./admission');
const { readPrivateJson, writePrivateJson, serialQueue } = require('./privateFile');

const DEVICE = /^[0-9a-f]{64}$/;
const HASH = DEVICE;
const FILE = /^[0-9a-f]{32}$/;
const MAX_PACKET = 4 * 1024 * 1024;
const MAX_FILES = 10000;
const MAX_SEEN = 10000;
const MAX_HEADS = 16;
const MAX_STORED_PACKET = MAX_PACKET * MAX_HEADS;
const MAX_ADMINS = 64;
const exact = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
const sorted = (list) => [...new Set(list)].sort();
const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const number = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff;
const list = (items, re, max) => Array.isArray(items) && items.length <= max
  && items.every((item) => typeof item === 'string' && re.test(item))
  && JSON.stringify(items) === JSON.stringify(sorted(items));
const roleBytes = (r) => Buffer.from(JSON.stringify(['integra/roles/v1', r.vault, r.epoch, r.creator, r.admins]));
const roleHash = (r) => digest(Buffer.concat([roleBytes(r), Buffer.from(r.sig, 'hex')]));
// `memberPins` (members may add General Pins, groupPins.js) is present only when on, and `invitesOff`
// (invitations are cut: nobody new is admitted and nobody mints a code) only when invitations are cut,
// so a policy signed before either existed reads, and hashes, exactly as it did.
const policyBytes = (p) => Buffer.from(JSON.stringify(['integra/permissions/v1', p.vault, p.roles,
  p.clock, p.seen, p.locked, p.readOnly, p.cut.index,
  Object.entries(p.cut.docs).sort(([a], [b]) => a.localeCompare(b)), p.author, plainCredential(p.cred),
  ...(p.memberPins === true ? ['memberPins'] : []), ...(p.invitesOff === true ? ['invitesOff'] : []), ...(p.memberInvites === true ? ['memberInvites'] : []),
  ...(p.areas ? ['areas', p.areas] : []), ...(p.everyone ? ['everyone', p.everyone] : [])]));
const POLICY_FIELDS = ['vault', 'roles', 'clock', 'seen', 'locked', 'readOnly', 'cut', 'author', 'cred', 'sig'];
const policyId = (p) => digest(Buffer.concat([policyBytes(p), Buffer.from(p.sig, 'hex')]));
const packetHash = (packet) => digest(Buffer.from(JSON.stringify([roleHash(packet.roles), sorted(packet.heads.map(policyId))])));

function makeRoles(vault, epoch, creator, admins, adminSecretKey) {
  const r = { vault, epoch, creator, admins: sorted(admins) };
  return { ...r, sig: keys.sign(roleBytes(r), adminSecretKey).toString('hex') };
}

function readRoles(r, vault, adminPublicKey) {
  if (!exact(r, ['vault', 'epoch', 'creator', 'admins', 'sig']) || r.vault !== vault
      || !number(r.epoch) || !DEVICE.test(r.creator) || !list(r.admins, DEVICE, MAX_ADMINS)
      || r.admins.includes(r.creator) || typeof r.sig !== 'string' || !/^[0-9a-f]{128}$/.test(r.sig)
      || require('./authorityChain').verifyFor(adminPublicKey, 'roles', r.epoch, Buffer.from(r.sig, 'hex'), roleBytes(r)) < 0) throw new Error('Invalid administrator designation');
  return r;
}

function readCut(cut) {
  const reference = (r) => exact(r, ['hash', 'size']) && HASH.test(r.hash)
    && Number.isSafeInteger(r.size) && r.size >= 0 && r.size <= 64 * 1024 * 1024;
  if (!exact(cut, ['index', 'docs']) || !reference(cut.index)
      || !cut.docs || typeof cut.docs !== 'object' || Array.isArray(cut.docs)
      || Object.keys(cut.docs).length > MAX_FILES
      || !Object.entries(cut.docs).every(([id, ref]) => FILE.test(id) && reference(ref))) throw new Error('Invalid permission checkpoint');
}

function readPolicy(p, roles, { vault, adminPublicKey, admit }) {
  const extras = ['memberPins', 'invitesOff', 'memberInvites', 'areas', 'everyone'].filter((field) => Object.hasOwn(p, field));
  // `areas` (folder access, areas.js) is present only when non-empty.
  const lists = extras.filter((field) => field === 'areas');
  if (lists.some((field) => !Array.isArray(p[field]) || !p[field].length)) throw new Error('Invalid shared-vault permissions');
  try { if (p.areas) require('./areas').readAreas(p.areas); if (p.everyone) require('./areas').readEveryone(p.everyone); } catch { throw new Error('Invalid shared-vault permissions'); }
  if (!(exact(p, [...POLICY_FIELDS, ...extras]) && extras.every((field) => lists.includes(field) || field === 'everyone' || p[field] === true))
      || p.vault !== vault || p.roles !== roleHash(roles) || !number(p.clock)
      || !list(p.seen, HASH, MAX_SEEN) || !list(p.readOnly, FILE, 10000)
      || typeof p.locked !== 'boolean' || !DEVICE.test(p.author)
      || typeof p.sig !== 'string' || !/^[0-9a-f]{128}$/.test(p.sig)) throw new Error('Invalid shared-vault permissions');
  readCut(p.cut);
  const device = Buffer.from(p.author, 'hex');
  // A member who joined through a delegate carries a credential that needs the creator-signed grant
  // set, which only the live vault holds: when it supplies `admit`, that verdict is the admission.
  const admission = admit ? admit(device, p.cred) : checkCredential(p.cred, { vaultId: vault, adminPublicKey, device });
  const active = admission;
  // The creator is the device the roles name, holding a creator-type admission (ticket null); a device whose
  // authority was handed on keeps that admission, so the policies it signed under earlier roles still read.
  if (!admission || !active || active.revoked
      || (p.author === roles.creator ? admission.ticket !== null : !roles.admins.includes(p.author))
      || !keys.verify(Buffer.from(p.sig, 'hex'), policyBytes(p), device)) throw new Error('Permissions were not signed by an administrator');
  if (p.seen.includes(policyId(p))) throw new Error('Invalid permission ancestry');
  return p;
}

class Permissions {
  constructor({ file, vaultId, adminPublicKey, device, credential, adminSecretKey = null, admit }) {
    Object.assign(this, { file, vaultId, adminPublicKey, device, credential, adminSecretKey, admit });
    this.roles = null;
    this.heads = new Map();
    this.retired = new Set(); // branch heads a continuation retired
    this.continuation = 0;
    this.continuationPolicy = null;
    this.ready = false;
    this.busy = false;
    this.queue = serialQueue();
  }

  async open() {
    const saved = await readPrivateJson(this.file, 'shared-vault permissions', MAX_STORED_PACKET);
    // Branches a continuation retired (discontinuity.js). Kept across restarts: a retired branch
    // must not come back just because this computer was closed when it was retired.
    this.retired = new Set(Array.isArray(saved.retired) ? saved.retired.filter((id) => HASH.test(id)) : []);
    this.continuationPolicy = HASH.test(saved.continuationPolicy) ? saved.continuationPolicy : null;
    this.continuation = Number.isSafeInteger(saved.continuation) ? saved.continuation : 0;
    if (saved.roles) await this.accept({ roles: saved.roles, heads: saved.heads }, { persist: false });
    return this;
  }

  /** Record branch heads this vault has continued past. They are refused from now on. */
  retire(ids) {
    for (const id of ids) if (HASH.test(String(id))) this.retired.add(String(id));
  }

  get hash() {
    return this.roles && this.heads.size
      ? digest(Buffer.from(JSON.stringify([roleHash(this.roles), [...this.heads.keys()].sort()]))) : null;
  }
  get conflicted() { return this.heads.size > 1; }
  get locked() { return !this.ready || this.busy || this.conflicted || [...this.heads.values()].some((p) => p.locked); }
  get readOnly() { return new Set([...this.heads.values()].flatMap((p) => p.readOnly)); }
  /** Whether every member, not only administrators, may add General Pins. */
  get memberPins() { return this.heads.size > 0 && [...this.heads.values()].every((p) => p.memberPins === true); }
  /** Whether every member, not only administrators, may make invitation codes. Every head must say so: a fork never grants it. */
  get memberInvites() { return this.heads.size > 0 && [...this.heads.values()].every((p) => p.memberInvites === true); }
  /** Folder access (areas.js): the selected head's. Empty until an administrator makes some. */
  get areas() { return this.selected?.areas || []; }
  /** The vault-wide scope `{ epoch, checks }` (areas.js EVERYONE_ID): present once the vault seals everything it shares; else null. */
  get everyone() { return this.selected?.everyone || null; }
  /** Whether invitations are cut. Any head saying so cuts them: a fork never re-opens what one side closed. */
  get invitesOff() { return [...this.heads.values()].some((p) => p.invitesOff === true); }
  get selected() { return this.heads.get([...this.heads.keys()].sort()[0]) || null; }
  get cut() { return this.selected?.cut || null; }
  get isCreator() { return Boolean(this.roles && this.roles.creator === this.device.publicKey.toString('hex')); }
  isAdmin(device = this.device.publicKey.toString('hex')) {
    return Boolean(this.roles && (device === this.roles.creator || this.roles.admins.includes(device)));
  }
  canWrite(fileId, device = this.device.publicKey.toString('hex')) {
    return !this.locked && (!this.readOnly.has(fileId) || this.isAdmin(device));
  }
  canMetadata(fileId) { return !this.locked && !this.readOnly.has(fileId); }
  packet() { return this.roles ? { roles: this.roles, heads: [...this.heads.values()] } : null; }
  packets() {
    if (!this.roles) return [];
    const packets = [], roles = this.roles;
    let heads = [];
    for (const head of this.heads.values()) {
      const next = [...heads, head];
      if (Buffer.byteLength(JSON.stringify({ roles, heads: next })) > MAX_PACKET) {
        if (!heads.length) throw new Error('Permission packet is too large');
        packets.push({ roles, heads }); heads = [head];
      } else heads = next;
    }
    if (heads.length) packets.push({ roles, heads });
    return packets;
  }
  allowedBase(hash) { return Boolean(this.cut && [this.cut.index, ...Object.values(this.cut.docs)].some((r) => r.hash === hash)); }
  seen() { return sorted([...this.heads.keys(), ...[...this.heads.values()].flatMap((p) => p.seen)]); }

  async accept(packet, { persist = true, aggregate = false } = {}) {
    return this.queue(() => this.#accept(packet, persist, aggregate));
  }

  /**
   * Replace the accepted policy with exactly this packet's heads. Used only by a continuation
   * (discontinuity.js), where an administrator has chosen one verified copy and the others are
   * retired: merging would keep both branches current and leave the vault locked forever.
   *
   * Every head is verified here from scratch — roles signature, administrator signature, the
   * checkpoint cut, and that its author is still an admitted member — so installing a packet
   * cannot smuggle in a policy that `accept` would have refused.
   */
  async install(packet, options = {}) {
    return this.queue(() => this.#install(packet, options));
  }

  async #install(packet, { cont = this.continuation, retired = [] }) {
    if (!exact(packet, ['roles', 'heads']) || !Array.isArray(packet.heads) || !packet.heads.length
      || packet.heads.length > MAX_HEADS || Buffer.byteLength(JSON.stringify(packet)) > MAX_STORED_PACKET) throw new Error('Invalid continuation policy');
    const roles = readRoles(packet.roles, this.vaultId, this.adminPublicKey);
    const heads = new Map();
    for (const p of packet.heads) {
      heads.set(policyId(readPolicy(p, roles, { vault: this.vaultId, adminPublicKey: this.adminPublicKey, admit: this.admit })), p);
    }
    if (heads.size !== packet.heads.length) throw new Error('Invalid continuation policy');
    if (cont < this.continuation || (this.roles && (roles.epoch < this.roles.epoch
      || (roles.epoch === this.roles.epoch && roleHash(roles) !== roleHash(this.roles))))) throw new Error('Recovery would roll back accepted authority');
    const before = this.hash;
    this.retired = new Set([...this.retired, ...retired].filter(id => HASH.test(id) && !heads.has(id)));
    // The heads being replaced are the branch this continuation retires. Written down in the same
    // durable step as the new policy, so a crash cannot leave the old branch acceptable again.
    for (const id of this.heads.keys()) if (!heads.has(id)) this.retire([id]);
    // Only a newly synthesized checkpoint needs the retired-ancestry exception. An old
    // selected ancestor must not legitimize descendants made on the abandoned branch.
    const [selectedId, selectedHead] = heads.entries().next().value;
    const continuationPolicy = selectedHead.seen.some(id => this.retired.has(id)) ? selectedId : null;
    await writePrivateJson(this.file, { roles, heads: [...heads.values()], retired: [...this.retired], continuation: cont, continuationPolicy }, MAX_STORED_PACKET);
    this.continuation = cont; this.continuationPolicy = continuationPolicy;
    this.roles = roles; this.heads = heads;
    if (this.hash !== before) this.ready = false;
    return this.hash !== before;
  }

  async #accept(packet, persist, aggregate) {
    if (!exact(packet, ['roles', 'heads']) || Buffer.byteLength(JSON.stringify(packet)) > ((!persist || aggregate) ? MAX_STORED_PACKET : MAX_PACKET)
        || !Array.isArray(packet.heads) || !packet.heads.length || packet.heads.length > MAX_HEADS) throw new Error('Invalid permission packet');
    const roles = readRoles(packet.roles, this.vaultId, this.adminPublicKey);
    if (this.roles && roles.epoch < this.roles.epoch) return false;
    if (this.roles && roles.epoch === this.roles.epoch && roleHash(roles) !== roleHash(this.roles)) throw new Error('Conflicting creator administrator designations');
    const candidates = roles.epoch === this.roles?.epoch ? new Map(this.heads) : new Map();
    let fresh = 0;
    for (const p of packet.heads) {
      if (Buffer.byteLength(JSON.stringify({ roles, heads: [p] })) > MAX_PACKET) throw new Error('Permission packet is too large');
      const id = policyId(readPolicy(p, roles, {
        vault: this.vaultId, adminPublicKey: this.adminPublicKey, admit: this.admit,
      }));
      // A branch this vault continued past is never admissible again, however valid its
      // administrator signature is. This is what makes a late peer on the old branch harmless:
      // its policy is refused here, in verified service state, not filtered in the window.
      if (this.retired?.has(id) || (p.seen.some(ancestor => this.retired.has(ancestor))
        && id !== this.continuationPolicy && !p.seen.includes(this.continuationPolicy))) continue;
      // The Everyone scope is a one-way switch: a policy that has seen a policy with it cannot drop it.
      if (!p.everyone && p.seen.some((ancestor) => candidates.get(ancestor)?.everyone || this.heads?.get(ancestor)?.everyone)) throw new Error('Sealed sharing cannot be switched off');
      candidates.set(id, p); fresh += 1;
    }
    if (!fresh && roles.epoch === this.roles?.epoch) return false;
    for (const [id, p] of [...candidates]) {
      for (const [otherId, other] of candidates) {
        if (otherId !== id && other.seen.includes(id)) {
          if (other.clock <= p.clock) throw new Error('Invalid permission sequence');
          candidates.delete(id); break;
        }
      }
    }
    if (candidates.size > MAX_HEADS) throw new Error('Too many concurrent permission changes; contact the creator');
    const before = this.hash;
    const next = { roles, heads: [...candidates.values()] };
    if (persist) await writePrivateJson(this.file, { ...next, retired: [...(this.retired || [])], continuation: this.continuation, continuationPolicy: this.continuationPolicy }, MAX_STORED_PACKET);
    this.roles = roles; this.heads = candidates;
    if (this.hash !== before) this.ready = false;
    return this.hash !== before;
  }

  make({ cut, locked, readOnly, admins = null, memberPins = false, invitesOff = false, memberInvites = false, areas = null, everyone = null, creator: successor = null }) {
    if (this.roles && !this.isAdmin() && !successor) throw new Error('Only the creator or a designated administrator can change permissions');
    const creator = successor || this.roles?.creator || this.device.publicKey.toString('hex');
    let roles = this.roles;
    if (!roles || admins !== null) {
      if (!this.adminSecretKey || (roles && !this.isCreator && !successor)) throw new Error('Only the creator can designate administrators');
      roles = makeRoles(this.vaultId, (roles?.epoch ?? -1) + 1, creator, admins || [], this.adminSecretKey);
    }
    const seen = roles === this.roles ? this.seen() : [];
    if (seen.length > MAX_SEEN) throw new Error('Permission history is full; the creator must refresh administrator designations');
    const p = { vault: this.vaultId, roles: roleHash(roles),
      clock: roles === this.roles ? Math.max(0, ...[...this.heads.values()].map((h) => h.clock)) + 1 : 0,
      seen, locked: Boolean(locked), readOnly: sorted(readOnly || []), cut,
      author: this.device.publicKey.toString('hex'), cred: plainCredential(this.credential) };
    if (memberPins === true) p.memberPins = true;
    if (invitesOff === true) p.invitesOff = true;
    if (areas?.length) p.areas = areas;
    if (memberInvites === true) p.memberInvites = true;
    if (everyone) p.everyone = everyone;
    p.sig = keys.sign(policyBytes(p), this.device.secretKey).toString('hex');
    const packet = { roles, heads: [p] };
    readRoles(roles, this.vaultId, this.adminPublicKey);
    readPolicy(p, roles, { vault: this.vaultId, adminPublicKey: this.adminPublicKey, admit: this.admit });
    if (Buffer.byteLength(JSON.stringify(packet)) > MAX_PACKET) throw new Error('Permission packet is too large');
    return packet;
  }
}

module.exports = { Permissions, makeRoles, readRoles, readPolicy, policyId, roleHash, packetHash, digest,
  MAX_PACKET, MAX_STORED_PACKET, MAX_FILES, MAX_HEADS, readCut };
