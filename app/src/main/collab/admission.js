'use strict';
/*
 * Who may be in a shared vault: admission, signed by the vault's creator.
 *
 * Holding the vault key K finds the others and proves itself on a connection, but it is not
 * enough to be let in. Every device also presents a credential that chains to the admin key
 * in the invite, so the members list is something the creator signed, not something any
 * member can write into:
 *
 *   creator's device   admin signs   "integra/admit/v1"  ‖ vault ‖ device
 *   invited device     admin signs   "integra/ticket/v1" ‖ vault ‖ ticket   (one per invite link)
 *                      ticket signs  "integra/admit/v1"  ‖ vault ‖ device   (by the joining Mac)
 *
 * An invite link carries its ticket's secret, so a link is one person's admission: every
 * device that joins with it counts as theirs, and removing them revokes the ticket — each of
 * those devices at once, including any they added on purpose before being removed.
 *
 * What a member says about itself (alias, colour) is signed by its own device key, so no one
 * else can rename it, and it is only ever shown beside an admitted device.
 *
 * A member may also invite, when the creator has given its device an `invite` grant; that chain
 * (root → grant → ticket → device) is the section further down.
 */
const sodium = require('sodium-native');
const { sign, verify, cleanName, encodeDelegatedInvite } = require('./keys');
const grants = require('./grants');
const sets = require('./grantSet');
const chain = require('./authorityChain');

const HEX32 = /^[0-9a-f]{64}$/;
const HEX64 = /^[0-9a-f]{128}$/;
const VAULT_ID = /^[0-9a-f]{32}$/;
const TICKET = 'integra/ticket/v1';
const ADMIT = 'integra/admit/v1';
const MEMBER = 'integra/member/v1';
const BIND = 'integra/device-ticket/v1';
const credentialBody = ({ t, ts, b }) => Buffer.from(JSON.stringify([t, ts, b]));

const message = (label, vaultId, ...parts) => Buffer.concat([Buffer.from(label), Buffer.from(vaultId, 'hex'), ...parts]);

function pairFromSeed(seed) {
  const publicKey = Buffer.alloc(sodium.crypto_sign_PUBLICKEYBYTES);
  const secretKey = Buffer.alloc(sodium.crypto_sign_SECRETKEYBYTES);
  sodium.crypto_sign_seed_keypair(publicKey, secretKey, seed);
  return { publicKey, secretKey };
}

/** A new invite's ticket, made on the creator's device: its secret seed and the admin's signature. */
function newTicket(vaultId, adminSecretKey) {
  const seed = Buffer.alloc(32);
  sodium.randombytes_buf(seed);
  const { publicKey } = pairFromSeed(seed);
  return { seed, sig: sign(message(TICKET, vaultId, publicKey), adminSecretKey) };
}

/** Whether a ticket (from an invite) was made by this vault's creator. */
function ticketValid(vaultId, adminPublicKey, seed, sig) {
  return Buffer.isBuffer(seed) && seed.length === 32 && chain.verifyFor(adminPublicKey, 'credential', null, sig, message(TICKET, vaultId, pairFromSeed(seed).publicKey)) >= 0;
}

/** The credential a joining device makes from its invite's ticket. */
function admitWithTicket(vaultId, { seed, sig }, device) {
  const ticket = pairFromSeed(seed);
  const cred = {
    t: ticket.publicKey.toString('hex'),
    ts: Buffer.from(sig).toString('hex'),
    b: sign(message(ADMIT, vaultId, device.publicKey), ticket.secretKey).toString('hex'),
  };
  // A ticket holder can sign any public key. The device must also consent to this binding.
  return bindCredential(vaultId, cred, device);
}

/** Upgrade this Mac's own saved admission without retaining its invite's secret seed. */
function bindCredential(vaultId, cred, device) {
  return { t: cred.t, ts: cred.ts, b: cred.b,
    d: sign(message(BIND, vaultId, device.publicKey, credentialBody(cred)), device.secretKey).toString('hex') };
}

/** The creator's own device, admitted by the admin key directly. */
function admitByAdmin(vaultId, adminSecretKey, devicePublicKey) {
  return { a: sign(message(ADMIT, vaultId, devicePublicKey), adminSecretKey).toString('hex') };
}

// --- a member's ticket: the grant is the authority -------------------------------------------------
//
// The creator is not the only one who may invite. A member device that holds a live `invite` grant
// in the creator's signed set (grantSet.js) mints the *same* ticket with its own key, so one
// signature check does both jobs; what differs is who the ticket must verify against, and that the
// signer must be authorised. The credential therefore carries `via` (the member device) and `g`
// (the generation whose grant it used), and a verifier walks the whole chain:
//
//   creator's admin key signs  the grant set        (grantSet.js)          → the authority
//   the member device signs    the grant            (grants.js)            → bound to its own key
//   the member device signs    "integra/ticket/v1" ‖ vault ‖ ticket        → the invite it may hand out
//   the ticket signs           "integra/admit/v1"  ‖ vault ‖ device        → the seat it grants
//   the joining device signs   "integra/device-ticket/v2" ‖ vault ‖ device ‖ body  → its own consent
//
// A grant whose generation the creator has moved past is simply *absent* from the current set, so a
// revocation needs nobody to delete anything: the chain fails at the grant and the refusal can name
// it. The `limit` on a grant is carried and reported (`rosterGrants`) but is **not enforced anywhere
// yet**: what the roster caps is seats per *ticket* (`roster.js` MAX_PER_TICKET) and seats per vault,
// which are different counts from a grant's own device limit. Enforcing that limit is owed by T1.5.

const BIND_GRANT = 'integra/device-ticket/v2';
const GRANTED_FIELDS = ['t', 'ts', 'b', 'd', 'via', 'g'];
const grantedBody = ({ t, ts, b, via, g }) => Buffer.from(JSON.stringify([t, ts, b, via, g]));

/** The ticket a member device mints from its own invite grant — the same record, its own signature. */
function grantedTicket(vaultId, memberDevice) {
  return newTicket(vaultId, memberDevice.secretKey);
}

/** The `invite` grant `set` holds for `device` when it is live and really signed by it, else null. */
function liveInviteGrant(set, vaultId, device, now) {
  const row = findInviteGrant(set, vaultId, device);
  if (!row) return null;
  return grants.verify(row, { vaultId, publicKey: Buffer.from(device, 'hex'), now });
}

/** The raw `invite` grant row a set holds for `device`, before its signature is checked. */
function findInviteGrant(set, vaultId, device) {
  if (!set || set.vault !== vaultId || !Array.isArray(set.grants) || !HEX32.test(device || '')) return null;
  return set.grants.find((row) => row && row.device === device && row.kind === 'invite') || null;
}

/** The delegated credential's fields, before the joining device's own consent bind. */
function grantedCred(vaultId, { seed, sig, via, generation }, joiningDevice) {
  if (!HEX32.test(String(via))) throw new Error('That invitation does not name the member device that issued it');
  if (!Number.isSafeInteger(generation) || generation < 0 || generation > grants.MAX_GENERATION) {
    throw new Error('That invitation does not name a grant generation');
  }
  const ticket = pairFromSeed(seed);
  return {
    t: ticket.publicKey.toString('hex'),
    ts: Buffer.from(sig).toString('hex'),
    b: sign(message(ADMIT, vaultId, joiningDevice.publicKey), ticket.secretKey).toString('hex'),
    via,
    g: generation,
  };
}

/** The credential a joining device makes from a member device's ticket and its grant. */
function admitWithGrant(vaultId, { seed, sig }, grant, memberDevice, joiningDevice) {
  const via = memberDevice.publicKey.toString('hex');
  if (!grant || grant.device !== via || grant.kind !== 'invite') throw new Error('That grant is not this device’s invitation grant');
  return bindGranted(vaultId, grantedCred(vaultId, { seed, sig, via, generation: grant.generation }, joiningDevice), joiningDevice);
}

/**
 * The credential a joining device makes from a *delegated* invite code — the one `keys.decodeInvite`
 * returns with `delegated: true`. The code names the inviting member device (`via`) and the grant
 * generation it used, but carries no grant row: the joiner has no creator-signed set yet, and the row
 * is found by whoever verifies the credential, not by whoever builds it. What this produces is
 * therefore a **pending** credential — `checkCredential` refuses a delegated credential handed no
 * set, so it admits nobody (no roster seat, no document) until the raw creator-signed set is in hand
 * (T1.4b). Only the joining device's own key can bind it, so a code passed on to a third device is
 * refused. It refuses a creator's own (v3) invite: that one chains to the admin key, not to a grant.
 */
function admitFromDelegatedInvite(decoded, joiningDevice) {
  const seed = decoded?.ticket?.seed, sig = decoded?.ticket?.sig;
  if (!decoded || decoded.delegated !== true || !VAULT_ID.test(String(decoded.vaultId))
    || !Buffer.isBuffer(seed) || seed.length !== 32 || !Buffer.isBuffer(sig) || sig.length !== 64) {
    throw new Error('That invite was not made by a member of this vault');
  }
  const fields = { seed, sig, via: decoded.via, generation: decoded.generation };
  return bindGranted(decoded.vaultId, grantedCred(decoded.vaultId, fields, joiningDevice), joiningDevice);
}

/** The joining device's consent to a delegated credential, signed with its own key. */
function bindGranted(vaultId, cred, joiningDevice) {
  return { t: cred.t, ts: cred.ts, b: cred.b, via: cred.via, g: cred.g,
    d: sign(message(BIND_GRANT, vaultId, joiningDevice.publicKey, grantedBody(cred)), joiningDevice.secretKey).toString('hex') };
}

/**
 * The invite code a member device mints from its own `invite` grant in the raw `set` as stored
 * (signature included) — or null when the set is not one this vault's creator signed, or holds no
 * live grant for that device. The authority is verified here rather than taken from the caller, so a
 * set this device cannot vouch for mints nothing. The code names the inviting device and the grant's
 * generation, so a joiner that has the creator-signed set can walk root → grant → ticket → device.
 */
function memberInviteCode(set, vaultId, device, { key, epoch, adminPublicKey, name }) {
  if (!Buffer.isBuffer(device?.publicKey) || !Buffer.isBuffer(device?.secretKey)) return null;
  const authority = sets.verifySet(set, { vaultId, publicKey: adminPublicKey });
  if (!authority) return null;
  const via = device.publicKey.toString('hex');
  const grant = liveInviteGrant(authority, vaultId, via);
  if (!grant) return null;
  return encodeDelegatedInvite({ key, epoch, adminPublicKey, ticket: grantedTicket(vaultId, device), name, via, generation: grant.generation });
}

/**
 * The invite code any member mints by default: a ticket signed by its own device, naming that device as
 * the inviter (generation 0 — no grant is involved). A verifier accepts it when the inviter is a member
 * it lists; whether invitations are allowed at all is the vault's signed permission, checked by the caller.
 */
function vouchedInviteCode(vaultId, device, { key, epoch, adminPublicKey, name }) {
  if (!Buffer.isBuffer(device?.publicKey) || !Buffer.isBuffer(device?.secretKey)) return null;
  return encodeDelegatedInvite({ key, epoch, adminPublicKey, ticket: grantedTicket(vaultId, device), name, via: device.publicKey.toString('hex'), generation: 0 });
}

/** `{ record }` when `cred` admits `device`, `{ reason }` when it does not — one walk, two readers. */
function evaluate(cred, { vaultId, adminPublicKey, device, grantSet, now, vouch } = {}) {
  if (!cred || typeof cred !== 'object' || Array.isArray(cred) || !Buffer.isBuffer(device) || device.length !== 32) {
    return { reason: 'That admission is not one Integra can read.' };
  }
  const admitted = message(ADMIT, vaultId, device);
  const fields = Object.keys(cred);
  if (typeof cred.a === 'string') {
    if (fields.length !== 1 || !HEX64.test(cred.a)) return { reason: 'That admission is not one Integra can read.' };
    const made = chain.verifyFor(adminPublicKey, 'credential', null, Buffer.from(cred.a, 'hex'), admitted);
    // The retired authority's own device keeps its seat but is no longer the creator, and admits nobody new.
    return made >= 0
      ? { record: { ticket: null, creator: made === chain.generationOf(adminPublicKey), ...(made < chain.generationOf(adminPublicKey) ? { retired: true } : {}) } }
      : { reason: 'That device was not admitted by this vault’s creator.' };
  }
  if (fields.length === 4) {
    if (!HEX32.test(cred.t) || !HEX64.test(cred.ts) || !HEX64.test(cred.b) || !HEX64.test(cred.d)) return { reason: 'That admission is not one Integra can read.' };
    const ticket = Buffer.from(cred.t, 'hex');
    const issued = chain.verifyFor(adminPublicKey, 'credential', null, Buffer.from(cred.ts, 'hex'), message(TICKET, vaultId, ticket));
    if (issued < 0) return { reason: 'That invitation was not issued by this vault’s creator.' };
    if (!verify(Buffer.from(cred.b, 'hex'), admitted, ticket)) return { reason: 'That invitation does not name this device.' };
    if (!verify(Buffer.from(cred.d, 'hex'), message(BIND, vaultId, device, credentialBody(cred)), device)) return { reason: 'That invitation was not accepted on this device.' };
    return { record: { ticket: cred.t, creator: false, ...(issued < chain.generationOf(adminPublicKey) ? { retired: true } : {}) } };
  }
  if (fields.length !== GRANTED_FIELDS.length || !GRANTED_FIELDS.every((field) => Object.hasOwn(cred, field))) return { reason: 'That admission is not one Integra can read.' };
  if (!HEX32.test(cred.via) || !HEX32.test(cred.t) || !HEX64.test(cred.ts) || !HEX64.test(cred.b) || !HEX64.test(cred.d)) return { reason: 'That admission is not one Integra can read.' };
  if (!Number.isSafeInteger(cred.g) || cred.g < 0 || cred.g > grants.MAX_GENERATION) return { reason: 'That admission is not one Integra can read.' };
  // By default any member may invite: the caller's `vouch` says whether `via` is a member this vault
  // lists and has not removed, and the ticket is then only a signature by that member's device. Without
  // that, the authority is the creator-signed set, checked *here*, not on the caller's word: a set a
  // member signed, or one for another vault, must not admit anyone because a caller forgot.
  let grant = null;
  if (!(typeof vouch === 'function' && vouch(cred.via) === true)) {
    const authority = sets.verifySet(grantSet, { vaultId, publicKey: adminPublicKey });
    if (!authority) return { reason: typeof vouch === 'function' ? 'That invitation was made by someone this vault does not list as a member.' : 'The list of invitations this vault is using is not one its creator signed.' };
    if (!findInviteGrant(authority, vaultId, cred.via)) {
      return { reason: 'That invitation was made with a grant the vault’s creator has withdrawn — ask them for a new invite.' };
    }
    grant = liveInviteGrant(authority, vaultId, cred.via, now);
    if (!grant) return { reason: 'The grant that invitation used is no longer valid — it has run out or was not signed by that member’s device.' };
  }
  const ticket = Buffer.from(cred.t, 'hex');
  if (!verify(Buffer.from(cred.ts, 'hex'), message(TICKET, vaultId, ticket), Buffer.from(cred.via, 'hex'))) return { reason: 'That invitation was not issued by the member it names.' };
  if (!verify(Buffer.from(cred.b, 'hex'), admitted, ticket)) return { reason: 'That invitation does not name this device.' };
  if (!verify(Buffer.from(cred.d, 'hex'), message(BIND_GRANT, vaultId, device, grantedBody(cred)), device)) return { reason: 'That invitation was not accepted on this device.' };
  return { record: { ticket: cred.t, creator: false, via: cred.via, ...(grant ? { grant: { device: grant.device, kind: grant.kind, generation: grant.generation } } : {}) } };
}

/**
 * `{ ticket, creator }` when `cred` admits `device` (a 32-byte key) to this vault, else null.
 * `ticket` is the hex ticket key (null for the creator), the handle removal revokes. A credential
 * made from a member's grant additionally carries `via` and `grant`, and is admitted only when the
 * caller passes the raw creator-signed `grantSet` it chains to — the set's own signature is verified
 * here against `adminPublicKey`, so a member-signed or foreign set carries no authority, and a
 * delegated credential with no set at all is refused rather than admitted on trust.
 */
function checkCredential(cred, options) {
  return evaluate(cred, options).record || null;
}

/** Why `cred` does not admit `device`, in words a person can read; null when it does. */
function admissionReason(cred, options) {
  return evaluate(cred, options).reason || null;
}

/** A copy of a credential holding only its known fields (for storing and sending). */
function plainCredential(cred) {
  if (!cred || typeof cred !== 'object') return null;
  if (typeof cred.a === 'string') return { a: cred.a };
  if (typeof cred.via === 'string') {
    return { t: String(cred.t), ts: String(cred.ts), b: String(cred.b), via: String(cred.via), g: Number(cred.g), d: String(cred.d) };
  }
  return { t: String(cred.t), ts: String(cred.ts), b: String(cred.b), ...(typeof cred.d === 'string' ? { d: cred.d } : {}) };
}

// --- what a member says about itself -----------------------------------------------------------

const memberBody = ({ alias, color, lastSeen }) => Buffer.from(JSON.stringify([alias, color, lastSeen]));

/** This device's entry in the members list, signed by it. */
function signMember(vaultId, device, { alias, color, lastSeen }) {
  const entry = { alias: cleanName(alias), color: Number.isSafeInteger(color) && color >= 0 && color <= 255 ? color : 0, lastSeen: Number.isSafeInteger(lastSeen) && lastSeen >= 0 ? lastSeen : 0 };
  return { ...entry, sig: sign(message(MEMBER, vaultId, device.publicKey, memberBody(entry)), device.secretKey).toString('hex') };
}

/** `{alias, color, lastSeen}` when the entry is signed by `device` (32 bytes), else null. */
function readMember(vaultId, device, raw) {
  if (!raw || typeof raw !== 'object' || Object.keys(raw).length !== 4 || typeof raw.sig !== 'string' || !HEX64.test(raw.sig)) return null;
  if (typeof raw.alias !== 'string' || raw.alias.length > 40 || Buffer.byteLength(raw.alias) > 160 || raw.alias !== cleanName(raw.alias)) return null;
  if (!Number.isSafeInteger(raw.color) || raw.color < 0 || raw.color > 255 || !Number.isSafeInteger(raw.lastSeen) || raw.lastSeen < 0) return null;
  const entry = { alias: raw.alias, color: raw.color, lastSeen: raw.lastSeen };
  if (!verify(Buffer.from(raw.sig, 'hex'), message(MEMBER, vaultId, device, memberBody(entry)), device)) return null;
  return { ...entry, alias: cleanName(entry.alias) };
}

module.exports = {
  newTicket, ticketValid, admitWithTicket, admitByAdmin, bindCredential, checkCredential, admissionReason, plainCredential, signMember, readMember,
  grantedTicket, vouchedInviteCode, admitWithGrant, admitFromDelegatedInvite, bindGranted, memberInviteCode, liveInviteGrant, findInviteGrant, GRANTED_FIELDS, BIND_GRANT,
};
