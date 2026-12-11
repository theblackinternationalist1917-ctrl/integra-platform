'use strict';
// A frozen vault still accepts bounded, authenticated roster repair and presence.
// Junk map roots and unsigned roster entries cannot consume its emergency control budget.
const { checkCredential, plainCredential, readMember } = require('./admission');

const DEVICE = /^[0-9a-f]{64}$/;
const ROOTS = new Set(['files', 'folders', 'devices', 'members', 'faces', 'plans', 'reminders', 'chat', 'comments', 'pins', 'groups', 'groupKeys', 'groupChat', 'network', 'dms', 'dmKeys', 'dmChat', 'claims', 'areaKeys']);
const MAX_DEVICES = 10000;
const MAX_PER_TICKET = 32;
const caches = new WeakMap();
const exact = (raw, fields) => raw && typeof raw === 'object' && !Array.isArray(raw)
  && Object.keys(raw).length === fields.length && fields.every(field => Object.hasOwn(raw, field));

function validateRoots(doc) {
  for (const name of doc.share.keys()) {
    if (!ROOTS.has(name)) throw new Error('Unexpected shared metadata root');
    const map = doc.getMap(name);
    if (map._start !== null) throw new Error('Shared metadata roots must contain maps only');
  }
}

function cache(shared) {
  const owner = shared.adminPublicKey;
  if (!owner || typeof owner !== 'object') throw new Error('Roster verification authority is missing');
  let value = caches.get(owner);
  if (!value) { value = { credentials: new Map(), members: new Map() }; caches.set(owner, value); }
  return value;
}

function memo(values, device, raw, verify) {
  const serial = JSON.stringify(raw), known = values.get(device);
  if (known?.serial === serial) return known.value;
  const value = verify();
  if (value) {
    values.set(device, { serial, value });
    if (values.size > MAX_DEVICES) values.delete(values.keys().next().value);
  }
  return value;
}

function credential(shared, device, raw) {
  if (!DEVICE.test(device)) return null;
  const fields = typeof raw?.a === 'string' ? ['a'] : typeof raw?.via === 'string' ? ['t', 'ts', 'b', 'via', 'g', 'd'] : ['t', 'ts', 'b', 'd'];
  if (!exact(raw, fields) || !fields.every(field => (field === 'g' ? Number.isSafeInteger(raw.g) : typeof raw[field] === 'string' && raw[field].length <= 128))) return null;
  // Only an admitting verdict is memoised, so a credential refused for want of the grant set is read again once it arrives.
  return memo(cache(shared).credentials, device, raw, () => checkCredential(raw, {
    vaultId: shared.id, adminPublicKey: shared.adminPublicKey, device: Buffer.from(device, 'hex'), grantSet: shared.grantSet, vouch: shared.vouch,
  }));
}

function member(shared, device, raw) {
  if (!DEVICE.test(device) || !exact(raw, ['alias', 'color', 'lastSeen', 'sig'])
      || typeof raw.alias !== 'string' || raw.alias.length > 40
      || typeof raw.sig !== 'string' || raw.sig.length !== 128) return null;
  return memo(cache(shared).members, device, raw, () => readMember(shared.id, Buffer.from(device, 'hex'), raw));
}

function revoked(shared, device, admitted) {
  return shared.roster?.isRevoked(device, admitted.ticket) === true;
}

/** Whether `device` is a member: one the roster knows, or admitted by its credential in `doc`, and not removed. */
function isAdmitted(shared, doc, device) {
  if (!DEVICE.test(device)) return false;
  if (shared.roster?.entry(device)) return !shared.roster.isRevoked(device);
  const entry = credential(shared, device, doc.getMap('devices').get(device));
  return Boolean(entry) && !revoked(shared, device, entry);
}

function validateLockedRoster(shared, doc, { historical = false } = {}) {
  validateRoots(doc);
  const devices = doc.getMap('devices'), members = doc.getMap('members');
  if (devices.size > MAX_DEVICES || members.size > MAX_DEVICES) throw new Error('Shared roster is too large');
  const admitted = new Map(), counts = new Map();
  const register = (device, entry) => {
    if (admitted.has(device)) return;
    if (admitted.size >= MAX_DEVICES) throw new Error('Shared roster is too large');
    if (entry.ticket) {
      const count = (counts.get(entry.ticket) || 0) + 1;
      if (count > MAX_PER_TICKET) throw new Error('Shared invite has too many devices');
      counts.set(entry.ticket, count);
    }
    admitted.set(device, entry);
  };
  for (const [device, raw] of devices) {
    const entry = credential(shared, device, raw);
    if (!entry || (!historical && revoked(shared, device, entry))) throw new Error('Unverified shared roster device');
    register(device, entry);
  }
  for (const [device, raw] of members) {
    let entry = admitted.get(device);
    if (!entry) {
      const known = shared.roster?.entry(device);
      entry = known && credential(shared, device, known.cred);
    }
    if (!entry || (!historical && revoked(shared, device, entry)) || !member(shared, device, raw))
      throw new Error('Unverified shared roster alias');
    register(device, entry);
  }
}

/** Project the private, verified roster; never authorize raw CRDT aliases at a checkpoint. */
function writeVerifiedRoster(shared, index) {
  const devices = index.getMap('devices'), members = index.getMap('members'), counts = new Map();
  let total = 0;
  for (const [device, known] of shared.roster.known) {
    const admitted = credential(shared, device, known.cred);
    if (!admitted || revoked(shared, device, admitted)) continue;
    if (++total > MAX_DEVICES) throw new Error('Verified shared roster is too large');
    if (admitted.ticket) {
      const count = (counts.get(admitted.ticket) || 0) + 1;
      if (count > MAX_PER_TICKET) throw new Error('Verified shared invite has too many devices');
      counts.set(admitted.ticket, count);
    }
    devices.set(device, plainCredential(known.cred));
    if (known.member && member(shared, device, known.member)) members.set(device, { ...known.member });
  }
}

module.exports = { validateRoots, validateLockedRoster, writeVerifiedRoster, isAdmitted };
