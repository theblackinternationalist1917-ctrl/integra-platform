'use strict';
/*
 * The keys of a shared vault, and the invite that carries them.
 *
 *   vault key K   32 random bytes, one per epoch. Holding it is membership: it is in the
 *                 invite, it names the swarm topic, and it proves you on every connection.
 *   device key    Ed25519, one per install. The Hyperswarm identity; an alias belongs to it.
 *   admin key     Ed25519, one per vault, kept by the creator's device. It signs who may join
 *                 (admission.js) and removals (members.js).
 *
 * All primitives are libsodium's (sodium-native, already under hyperdht): keyed BLAKE2b for
 * derivations and proofs, Ed25519 for signatures, sealed boxes for handing on a new key.
 */
const sodium = require('sodium-native');

const VERSION = 3; // Permission-aware collaboration; earlier apps must not silently join.
// A member's invite (delegated authority): the same fields plus the device whose `invite` grant
// signed the ticket and that grant's generation. It is a *newer* code version on purpose — an app
// that knows only VERSION refuses it in words ("from a newer Integra") instead of mis-reading it.
const DELEGATED_VERSION = 4;
// A member's invite that also says what it is for (plan 03 §5.5): a direct space (a contact code) and/or groups to join.
const PURPOSE_VERSION = 5;
const FLAG_DIRECT = 1;
const MAX_INVITE_GROUPS = 12;
const NAME_BYTES = 64;
const CHECK_BYTES = 4;
const LINK = 'integra://join/';

const bytes = (n) => Buffer.alloc(n);
const random = (n) => { const out = Buffer.alloc(n); sodium.randombytes_buf(out); return out; };
const text = (s) => Buffer.from(s, 'utf8');

/** Keyed BLAKE2b of a label: every value derived from K is separated by its purpose. */
function derive(key, label, size = 32, ...parts) {
  const out = bytes(size);
  sodium.crypto_generichash(out, Buffer.concat([text(label), ...parts]), key);
  return out;
}

function newVaultKey() { return random(32); }

function newSigningPair() {
  const publicKey = bytes(sodium.crypto_sign_PUBLICKEYBYTES);
  const secretKey = bytes(sodium.crypto_sign_SECRETKEYBYTES);
  sodium.crypto_sign_keypair(publicKey, secretKey);
  return { publicKey, secretKey };
}

/**
 * This Mac's identity in one vault, derived from its device key. A different identity per
 * vault means members of one vault cannot tell which other vaults this Mac is in.
 */
function deviceFor(device, vaultId) {
  const seed = bytes(32);
  sodium.crypto_generichash(seed, Buffer.concat([text('integra/device/v1'), Buffer.from(vaultId, 'hex')]), device.secretKey);
  const publicKey = bytes(sodium.crypto_sign_PUBLICKEYBYTES);
  const secretKey = bytes(sodium.crypto_sign_SECRETKEYBYTES);
  sodium.crypto_sign_seed_keypair(publicKey, secretKey, seed);
  return { publicKey, secretKey };
}

/** The swarm topic of one epoch's key. Public on the DHT; says nothing about the vault. */
function topicFor(key) { return derive(key, 'integra/topic/v1'); }

/** A vault's lasting id, the same across epochs: it is the admin key's. */
function vaultIdFor(adminPublicKey) {
  const out = bytes(16);
  sodium.crypto_generichash(out, Buffer.concat([text('integra/vault/v1'), adminPublicKey]));
  return out.toString('hex');
}

/**
 * Proof of K, bound to this connection and this device: the Noise handshake hash is unique
 * per connection (no replay), and the device key is the one the peer sees (no reflection).
 */
function proofFor(key, handshakeHash, deviceKey) {
  return derive(key, 'integra/auth/v1', 32, handshakeHash, deviceKey);
}

function proofMatches(key, handshakeHash, deviceKey, proof) {
  if (!Buffer.isBuffer(proof) || proof.length !== 32) return false;
  return sodium.sodium_memcmp(proofFor(key, handshakeHash, deviceKey), proof);
}

function sign(message, secretKey) {
  const signature = bytes(sodium.crypto_sign_BYTES);
  sodium.crypto_sign_detached(signature, message, secretKey);
  return signature;
}

function verify(signature, message, publicKey) {
  if (!Buffer.isBuffer(signature) || signature.length !== sodium.crypto_sign_BYTES) return false;
  if (!Buffer.isBuffer(publicKey) || publicKey.length !== sodium.crypto_sign_PUBLICKEYBYTES) return false;
  return sodium.crypto_sign_verify_detached(signature, message, publicKey);
}

/** A secret only one device can open: a new epoch's key, for a member who stays. */
function sealFor(secret, devicePublicKey) {
  const curve = bytes(sodium.crypto_box_PUBLICKEYBYTES);
  sodium.crypto_sign_ed25519_pk_to_curve25519(curve, devicePublicKey);
  const out = bytes(secret.length + sodium.crypto_box_SEALBYTES);
  sodium.crypto_box_seal(out, secret, curve);
  return out;
}

/** The secret, or null when the box was not sealed for this device. */
function openSealed(box, device) {
  if (!Buffer.isBuffer(box) || box.length <= sodium.crypto_box_SEALBYTES) return null;
  const pk = bytes(sodium.crypto_box_PUBLICKEYBYTES), sk = bytes(sodium.crypto_box_SECRETKEYBYTES);
  sodium.crypto_sign_ed25519_pk_to_curve25519(pk, device.publicKey);
  sodium.crypto_sign_ed25519_sk_to_curve25519(sk, device.secretKey);
  const out = bytes(box.length - sodium.crypto_box_SEALBYTES);
  return sodium.crypto_box_seal_open(out, box, pk, sk) ? out : null;
}

// --- names people choose ---------------------------------------------------------------------

const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** An alias or vault name as shown to others: no control or direction characters, bounded. */
function cleanName(value, max = 40) {
  if (typeof value !== 'string') return '';
  const text = value.toWellFormed().normalize('NFC').replace(UNSAFE, '').replace(/\s+/g, ' ').trim();
  let out = '';
  for (const char of text) { if (out.length + char.length > max) break; out += char; }
  return out.trim();
}

function cleanAlias(value) {
  const alias = cleanName(value, 40);
  if (!alias) throw new Error('Choose a name others will see');
  return alias;
}

// --- invites -----------------------------------------------------------------------------------

/*
 * An invite is version · epoch · K · admin public key · ticket seed · ticket signature ·
 * vault name, then a 4-byte checksum, as base64url: one line, the invite code people copy and
 * paste. The ticket (admission.js) is this code's own admission, signed by the creator. The
 * checksum turns a mistyped or cut-off code into "that invite is incomplete" rather than a key
 * that silently finds nobody. Codes made before 2026-10-13 were links (`integra://join/<code>`):
 * those still read, and still open Join when clicked (launcherCollab.js).
 */
function encodeInvite({ key, epoch, adminPublicKey, ticket, name }) {
  const label = text(cleanName(name, 60));
  const nameBytes = label.subarray(0, NAME_BYTES);
  const head = bytes(5);
  head[0] = VERSION;
  head.writeUInt32BE(epoch >>> 0, 1);
  const body = Buffer.concat([head, key, adminPublicKey, ticket.seed, ticket.sig, Buffer.from([nameBytes.length]), nameBytes]);
  return Buffer.concat([body, checksum(body)]).toString('base64url');
}

/**
 * A member's invite code, when the creator has given that member's device an `invite` grant
 * (grants.js / grantSet.js): identical to an invite, plus the inviting device (`via`) and the
 * generation of the grant it used. The ticket is signed by the member device, not the creator, so
 * the code alone is not an admission — a verifier walks root → grant → ticket → device, and the
 * grant set that carries the authority is relayed separately (T1.4b). Carrying `via` and the
 * generation keeps the code the size of an invite (the joiner finds the grant itself once it has
 * the creator-signed set), and mirrors the credential's own `via`/`g` fields (admission.js).
 */
function encodeDelegatedInvite({ key, epoch, adminPublicKey, ticket, name, via, generation }) {
  if (!/^[0-9a-f]{64}$/.test(String(via)) || !Number.isSafeInteger(generation) || generation < 0 || generation > 0xffffffff) {
    throw new Error('That is not an Integra invite');
  }
  const label = text(cleanName(name, 60));
  const nameBytes = label.subarray(0, NAME_BYTES);
  const head = bytes(5);
  head[0] = DELEGATED_VERSION;
  head.writeUInt32BE(epoch >>> 0, 1);
  const gen = bytes(4);
  gen.writeUInt32BE(generation, 0);
  const body = Buffer.concat([head, key, adminPublicKey, ticket.seed, ticket.sig, Buffer.from(via, 'hex'), gen, Buffer.from([nameBytes.length]), nameBytes]);
  return Buffer.concat([body, checksum(body)]).toString('base64url');
}

/**
 * A member's invite with a purpose: the delegated fields, then flags (1 = a direct space), the groups the newcomer
 * is to join (16 bytes each) and, when there are groups, the inviting device's signature over them (inviteClaims.js).
 * The groups are not the ticket's secret: only a manager's device acting on the signature adds the newcomer to them.
 */
function encodePurposeInvite({ key, epoch, adminPublicKey, ticket, name, via, generation, flags = 0, groups = [], groupSig = null }) {
  if (!/^[0-9a-f]{64}$/.test(String(via)) || !Number.isSafeInteger(generation) || generation < 0 || generation > 0xffffffff) throw new Error('That is not an Integra invite');
  if (!Array.isArray(groups) || groups.length > MAX_INVITE_GROUPS || !groups.every((g) => /^[0-9a-f]{32}$/.test(g))) throw new Error('Choose up to 12 groups');
  if (groups.length && (!Buffer.isBuffer(groupSig) || groupSig.length !== 64)) throw new Error('That is not an Integra invite');
  const label = text(cleanName(name, 60));
  const nameBytes = label.subarray(0, NAME_BYTES);
  const head = bytes(5);
  head[0] = PURPOSE_VERSION;
  head.writeUInt32BE(epoch >>> 0, 1);
  const gen = bytes(4);
  gen.writeUInt32BE(generation, 0);
  const body = Buffer.concat([head, key, adminPublicKey, ticket.seed, ticket.sig, Buffer.from(via, 'hex'), gen,
    Buffer.from([flags & 0xff, groups.length]), ...groups.map((g) => Buffer.from(g, 'hex')), ...(groups.length ? [groupSig] : []),
    Buffer.from([nameBytes.length]), nameBytes]);
  return Buffer.concat([body, checksum(body)]).toString('base64url');
}

const MIN_BODY = 5 + 32 + 32 + 32 + 64 + 1;
const MIN_DELEGATED_BODY = MIN_BODY + 36; // + via (32) + generation (4)
const MIN_PURPOSE_BODY = MIN_DELEGATED_BODY + 2; // + flags (1) + group count (1)

/** The first four bytes of the body's BLAKE2b (whose shortest output is 16). */
function checksum(body) {
  const out = bytes(16);
  sodium.crypto_generichash(out, body);
  return out.subarray(0, CHECK_BYTES);
}

function decodeInvite(input) {
  if (typeof input !== 'string' || input.length > 1200) throw new Error('That is not an Integra invite');
  let code = input.trim();
  if (code.toLowerCase().startsWith(LINK)) code = code.slice(LINK.length);
  code = code.replace(/[/\s]+$/, '');
  if (!/^[A-Za-z0-9_-]+$/.test(code)) throw new Error('That is not an Integra invite');
  const raw = Buffer.from(code, 'base64url');
  if (raw.length < 5 + CHECK_BYTES) throw new Error('That invite is incomplete — copy the whole code');
  const body = raw.subarray(0, raw.length - CHECK_BYTES), check = raw.subarray(raw.length - CHECK_BYTES);
  if (!sodium.sodium_memcmp(checksum(body), check)) throw new Error('That invite is incomplete or mistyped — copy the whole code');
  if (body[0] < VERSION) throw new Error('That invite is from an earlier Integra — ask the vault’s creator for a new code');
  if (body[0] > PURPOSE_VERSION) throw new Error('That invite is from a newer Integra — update to join');
  const purposeful = body[0] === PURPOSE_VERSION, delegated = purposeful || body[0] === DELEGATED_VERSION;
  const floor = purposeful ? MIN_PURPOSE_BODY : delegated ? MIN_DELEGATED_BODY : MIN_BODY;
  if (body.length < floor) throw new Error('That invite is incomplete — copy the whole code');
  const epoch = body.readUInt32BE(1);
  const key = Buffer.from(body.subarray(5, 37));
  const adminPublicKey = Buffer.from(body.subarray(37, 69));
  const ticket = { seed: Buffer.from(body.subarray(69, 101)), sig: Buffer.from(body.subarray(101, 165)) };
  const via = delegated ? body.subarray(165, 197).toString('hex') : null;
  const generation = delegated ? body.readUInt32BE(197) : null;
  let at = delegated ? 201 : 165, purpose = {};
  if (purposeful) {
    const flags = body[at], count = body[at + 1];
    if (count > MAX_INVITE_GROUPS) throw new Error('That is not an Integra invite');
    const need = at + 2 + count * 16 + (count ? 64 : 0) + 1;
    if (body.length < need) throw new Error('That invite is incomplete — copy the whole code');
    const groups = Array.from({ length: count }, (_, i) => body.subarray(at + 2 + i * 16, at + 18 + i * 16).toString('hex'));
    const groupSig = count ? Buffer.from(body.subarray(at + 2 + count * 16, at + 2 + count * 16 + 64)) : null;
    purpose = { direct: Boolean(flags & FLAG_DIRECT), flags, groups, groupSig };
    at = need - 1;
  }
  const nameLength = body[at];
  if (nameLength > NAME_BYTES || body.length !== at + 1 + nameLength) throw new Error('That is not an Integra invite');
  const name = cleanName(body.subarray(at + 1).toString('utf8'), 60) || 'Shared vault';
  return { epoch, key, adminPublicKey, ticket, name, vaultId: vaultIdFor(adminPublicKey),
    ...(delegated ? { delegated: true, via, generation } : {}), ...purpose };
}

/** A colour for a device, the same on every member's screen. */
function colorIndex(devicePublicKey, count) {
  return devicePublicKey.readUInt16BE(0) % count;
}

module.exports = {
  derive,
  newVaultKey, newSigningPair, deviceFor, topicFor, vaultIdFor, proofFor, proofMatches, sign, verify,
  sealFor, openSealed, cleanName, cleanAlias, encodeInvite, encodeDelegatedInvite, encodePurposeInvite, decodeInvite, colorIndex, LINK,
  VERSION, DELEGATED_VERSION, PURPOSE_VERSION, FLAG_DIRECT, MAX_INVITE_GROUPS,
};
