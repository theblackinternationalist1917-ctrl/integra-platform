'use strict';
/*
 * Delegated invitations: a grant is one member device's licence to act.
 *
 *   the member device   signs        "integra/invite-grant/v1" ‖ vault ‖ device ‖ body
 *   the creator's admin key   signs  the set that holds it        (grantSet.js)
 *   body = [kind, limit, notAfter, generation]
 *
 * A grant is what lets someone other than the creator do a bounded thing: mint an invitation
 * (`invite`), sign a key rotation (`rotate`), or remove a member (`administer`). The *holder's*
 * device signs it, so the vault id, the device key and every field are bound to one signature — a
 * grant lifted into another vault, or edited after signing, verifies for nobody, and a relay cannot
 * invent a row for a device that never consented to it.
 *
 * The authority is not this signature. It is the creator's signature over the whole list
 * (grantSet.js): a grant confers nothing on its own, and only a set the creator signed makes the
 * grants in it count. That split is deliberate — one signature check then does both jobs, and a
 * member can be handed authority without ever holding the admin key, which is the whole point of
 * delegated invitation. A consequence worth knowing at the call site: the creator cannot mint a
 * grant for a device unilaterally, because it would have no holder signature to include. The device
 * signs first and the creator ratifies it into the next generation.
 *
 * The `generation` ties it to the signed grant set (T1.2): a revoked grant is one whose
 * generation the creator has moved past, and `notAfter` is a second, independent end.
 *
 * Same shape as the other records: exact field set, HEX guards on every hex value, hard bounds
 * on every number, and a one-line code with a checksum so a truncated grant is refused by name.
 */
const { createHash, timingSafeEqual } = require('node:crypto');
const { sign: signBytes, verify: verifyBytes } = require('./keys');

const LABEL = 'integra/invite-grant/v1';
const KINDS = ['invite', 'rotate', 'administer'];
const HEX32 = /^[0-9a-f]{32}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const SIG = /^[0-9a-f]{128}$/;
const FIELDS = ['v', 'vault', 'device', 'kind', 'limit', 'notAfter', 'generation', 'sig'];
const MAX_LIMIT = 64;             // devices one grant may admit
const MAX_GENERATION = 0xffffffff; // the signed set is monotonic within a u32
const MAX_NOT_AFTER = 4102444800;  // 2100-01-01T00:00:00Z: a grant may not outlive the century
const CHECK_BYTES = 4;
const MAX_BODY = 384;
const MAX_CODE = 512;

const body = ({ kind, limit, notAfter, generation }) => Buffer.from(JSON.stringify([kind, limit, notAfter, generation]));
const message = (vaultId, device, fields) =>
  Buffer.concat([Buffer.from(LABEL), Buffer.from(vaultId, 'hex'), Buffer.from(device, 'hex'), body(fields)]);
const checksum = (bytes) => createHash('sha256').update(bytes).digest().subarray(0, CHECK_BYTES);

/** The four signed fields, or throw. Used by both `sign` and `verify`, so they cannot drift. */
function validFields(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid invite grant');
  const { kind, limit, notAfter, generation } = raw;
  if (!KINDS.includes(kind) || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT
    || !Number.isSafeInteger(notAfter) || notAfter < 0 || notAfter > MAX_NOT_AFTER
    || !Number.isSafeInteger(generation) || generation < 0 || generation > MAX_GENERATION) {
    throw new Error('Invalid invite grant');
  }
  return { kind, limit, notAfter, generation };
}

/** A grant signed by the device that will hold it. Throws rather than signing something unusable. */
function sign(vaultId, device, fields, secretKey) {
  if (!HEX32.test(vaultId) || !HEX64.test(device)) throw new Error('Invalid invite grant');
  const clean = validFields(fields);
  const grant = { v: 1, vault: vaultId, device, ...clean, sig: '' };
  grant.sig = signBytes(message(vaultId, device, clean), secretKey).toString('hex');
  return grant;
}

/**
 * The grant when it is well-formed, signed by `publicKey`, for `vaultId` and not expired — else
 * null. `now` is seconds; the caller passes its own clock so a test can place it. A grant is
 * refused for a wrong field set, an unknown kind, an out-of-range number, a foreign vault, a
 * signature by anyone else, or a past `notAfter`: every refusal is null, never a partial record.
 */
function verify(raw, { vaultId, publicKey, now = Math.floor(Date.now() / 1000) } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (Object.keys(raw).length !== FIELDS.length || !FIELDS.every((field) => Object.hasOwn(raw, field))) return null;
  if (raw.v !== 1 || raw.vault !== vaultId || !HEX32.test(raw.vault) || !HEX64.test(raw.device) || !SIG.test(raw.sig)) return null;
  if (!Number.isSafeInteger(now) || now < 0) return null;
  if (!Buffer.isBuffer(publicKey) || publicKey.length !== 32) return null;
  let clean;
  try { clean = validFields(raw); } catch { return null; }
  if (!verifyBytes(Buffer.from(raw.sig, 'hex'), message(raw.vault, raw.device, clean), publicKey)) return null;
  if (clean.notAfter <= now) return null;
  return { v: 1, vault: raw.vault, device: raw.device, ...clean };
}

/** Whether a verified grant has run out at `now`. Kept separate so a stale grant can be named. */
function expired(grant, now = Math.floor(Date.now() / 1000)) {
  return !grant || !Number.isSafeInteger(grant.notAfter) || grant.notAfter <= now;
}

/** A copy holding only the known fields (for storing, relaying and encoding). */
function cleanGrant(grant) {
  if (!grant || typeof grant !== 'object' || Array.isArray(grant)) return null;
  return {
    v: 1,
    vault: String(grant.vault),
    device: String(grant.device),
    kind: String(grant.kind),
    limit: Number(grant.limit),
    notAfter: Number(grant.notAfter),
    generation: Number(grant.generation),
    sig: String(grant.sig),
  };
}

/** One line, base64url, with a trailing checksum: the form a grant is copied or relayed in. */
function encode(grant) {
  const plain = cleanGrant(grant);
  if (!plain) throw new Error('Invalid invite grant');
  const bytes = Buffer.from(JSON.stringify(plain), 'utf8');
  if (bytes.length > MAX_BODY) throw new Error('Invite grant is too large');
  return Buffer.concat([bytes, checksum(bytes)]).toString('base64url');
}

/** The plain grant, or throw with words a person can read. Signature check is `verify`'s job. */
function decode(input) {
  if (typeof input !== 'string' || input.length > MAX_CODE) throw new Error('That is not an Integra invite grant');
  const code = input.trim();
  if (!/^[A-Za-z0-9_-]+$/.test(code)) throw new Error('That is not an Integra invite grant');
  const raw = Buffer.from(code, 'base64url');
  if (raw.length <= CHECK_BYTES || raw.length > MAX_BODY + CHECK_BYTES) throw new Error('That is not an Integra invite grant');
  const bytes = raw.subarray(0, raw.length - CHECK_BYTES);
  if (!timingSafeEqual(checksum(bytes), raw.subarray(raw.length - CHECK_BYTES))) {
    throw new Error('That invite grant is incomplete or mistyped — copy the whole code');
  }
  let parsed;
  try { parsed = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('That is not an Integra invite grant'); }
  const plain = cleanGrant(parsed);
  if (!plain) throw new Error('That is not an Integra invite grant');
  return plain;
}

module.exports = {
  sign, verify, encode, decode, cleanGrant, expired, validFields,
  KINDS, LABEL, FIELDS, MAX_LIMIT, MAX_GENERATION, MAX_NOT_AFTER, MAX_CODE,
};
