'use strict';
/*
 * The grant set: the creator's signed, numbered list of who may act.
 *
 *   creator's admin key signs   "integra/invite-grant-set/v1" ‖ vault ‖ generation ‖ grants
 *
 * A single grant (grants.js) is one device's licence. The *set* is what makes revocation possible:
 * the creator signs a whole generation, and a device whose grant is absent from the newest
 * generation is revoked — without needing anyone to delete anything, and without trusting a relay
 * that might drop one. Two properties matter and are pinned by tests:
 *
 *   1. monotonic — an older generation never overrides a newer one (`accept`);
 *   2. replace, never merge — a new generation is the whole list, so a grant that a relay forgot
 *      to forward does not silently survive (`accept` returns the incoming set untouched);
 *   3. one generation, one list — two creator-signed sets of one generation that differ are a
 *      conflict, and `accept` refuses it rather than letting whichever copy arrived last win. A
 *      removal is therefore expressed by bumping the generation, and a replay of an earlier
 *      revision of the same generation can never restore a grant the creator has dropped.
 *
 * The set is signed by the creator's *admin* key (not a member device key), which is what lets a
 * member verify it without knowing who relayed it. It is stored privately beside the vault secrets
 * and relayed with signed state; `saveSet`/`loadSet` are the private-file pair for the local copy.
 * Per-grant signatures are checked at the point of use (T1.3) — this module binds the list itself.
 */
const { createHash } = require('node:crypto');
const { sign: signBytes } = require('./keys');
const chain = require('./authorityChain');
const { cleanGrant, validFields, expired, MAX_GENERATION } = require('./grants');
const { readPrivateJson, writePrivateJson } = require('./privateFile');

const LABEL = 'integra/invite-grant-set/v1';
const HEX32 = /^[0-9a-f]{32}$/;
const SIG = /^[0-9a-f]{128}$/;
const FIELDS = ['v', 'vault', 'generation', 'grants', 'sig'];
const MAX_GRANTS = 256;           // devices one vault's grant list may hold
const MAX_SET_BYTES = 64 * 1024;  // the signed grants body, bounded like every other record
// The stored file carries that body plus the wrapper and the 128-hex signature (+212 B measured at
// 200 grants), so it needs its own bound — anything `verifySet` accepts must also be storable.
const MAX_FILE_BYTES = MAX_SET_BYTES + 1024;

const canonical = (grants) => Buffer.from(JSON.stringify(grants.map(cleanGrant)));
const message = (vaultId, generation, grants) =>
  Buffer.concat([Buffer.from(LABEL), Buffer.from(vaultId, 'hex'), Buffer.from(JSON.stringify(generation)), canonical(grants)]);

/**
 * Every grant in the list, or throw: right vault, not from a generation that has not happened yet, no device twice
 * for one kind. A grant carries the generation it was signed at, so a holder signs once and the creator can keep
 * it in every later list; only the creator's list decides whether it still counts.
 */
function validGrants(grants, vaultId, generation) {
  if (!Array.isArray(grants) || grants.length > MAX_GRANTS) throw new Error('Invalid invite grant set');
  const seen = new Set();
  const clean = grants.map((raw) => {
    const grant = cleanGrant(raw);
    if (!grant || grant.vault !== vaultId || grant.generation > generation || !SIG.test(grant.sig)) {
      throw new Error('Invalid invite grant set');
    }
    // Unknown kind, out-of-range limit, past the century: refused as a bad *set*, so a caller
    // never has to catch a grant-level message to know the list itself is wrong.
    try { validFields(grant); } catch { throw new Error('Invalid invite grant set'); }
    const key = `${grant.device} ${grant.kind}`;
    if (seen.has(key)) throw new Error('Invalid invite grant set');
    seen.add(key);
    return grant;
  });
  const bytes = canonical(clean);
  if (bytes.length > MAX_SET_BYTES) throw new Error('Invite grant set is too large');
  return clean;
}

/** The creator's signed generation. Throws rather than signing a list it cannot verify back. */
function signSet(vaultId, generation, grants, secretKey) {
  if (!HEX32.test(vaultId) || !Number.isSafeInteger(generation) || generation < 0 || generation > MAX_GENERATION) {
    throw new Error('Invalid invite grant set');
  }
  const clean = validGrants(grants, vaultId, generation);
  const set = { v: 1, vault: vaultId, generation, grants: clean, sig: '' };
  set.sig = signBytes(message(vaultId, generation, clean), secretKey).toString('hex');
  return set;
}

/**
 * The set when it is well-formed, signed by `publicKey` (the creator's admin key) and for
 * `vaultId` — else null. Every refusal is null, never a partial list: a set that verifies is
 * exactly what the creator signed, so a relay cannot add, drop or edit a grant.
 */
function verifySet(raw, { vaultId, publicKey } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (Object.keys(raw).length !== FIELDS.length || !FIELDS.every((field) => Object.hasOwn(raw, field))) return null;
  if (raw.v !== 1 || raw.vault !== vaultId || !HEX32.test(raw.vault) || !SIG.test(raw.sig)) return null;
  if (!Number.isSafeInteger(raw.generation) || raw.generation < 0 || raw.generation > MAX_GENERATION) return null;
  if (!Buffer.isBuffer(publicKey) || publicKey.length !== 32) return null;
  let clean;
  try { clean = validGrants(raw.grants, raw.vault, raw.generation); } catch { return null; }
  if (chain.verifyFor(publicKey, 'grants', raw.generation, Buffer.from(raw.sig, 'hex'), message(raw.vault, raw.generation, clean)) < 0) return null;
  return { v: 1, vault: raw.vault, generation: raw.generation, grants: clean };
}

/** The same grants, in the same order, byte for byte — what makes two sets one set. */
function sameList(a, b) {
  if (!Array.isArray(a?.grants) || !Array.isArray(b?.grants)) return false;
  try { return canonical(a.grants).equals(canonical(b.grants)); } catch { return false; }
}

/**
 * Which of `current` and `incoming` is in force. A strictly older generation never overrides a newer
 * one, and a newer generation replaces the list whole — never a merge, so the caller cannot keep a
 * grant the creator has dropped.
 *
 * The same generation must also carry the same list. A re-signed copy of it is the same set and is
 * taken as it stands; two sets of one generation that *differ* are a conflict and are refused
 * outright, because resolving that tie either way is wrong: in the arriving copy's favour it lets a
 * replay undo a removal, in the standing copy's favour it silently drops one. So a removal is
 * expressed by bumping the generation, and a caller that sees this refusal has a set to reconcile,
 * not one to use.
 */
function accept(current, incoming) {
  if (!current) return incoming || null;
  if (!incoming) return current;
  if (incoming.generation > current.generation) return incoming;
  if (incoming.generation < current.generation) return current;
  if (sameList(current, incoming)) return incoming;
  throw new Error(`Conflicting invite grant sets at generation ${incoming.generation}`);
}

/** The grants `previous` held that `next` does not: the revocations a roster shows by name. */
function revoked(previous, next) {
  if (!previous || !Array.isArray(previous.grants)) return [];
  const held = new Set((next?.grants || []).map((grant) => `${grant.device} ${grant.kind}`));
  return previous.grants
    .filter((grant) => !held.has(`${grant.device} ${grant.kind}`))
    .map((grant) => ({ device: grant.device, kind: grant.kind, generation: grant.generation }));
}

/** The grants still usable at `now`, each with whether it has run out — for the roster panel. */
function rosterGrants(set, now = Math.floor(Date.now() / 1000)) {
  if (!set || !Array.isArray(set.grants)) return [];
  return set.grants.map((grant) => ({
    device: grant.device, kind: grant.kind, limit: grant.limit,
    notAfter: grant.notAfter, generation: grant.generation, expired: expired(grant, now),
  }));
}

/** The private file one vault's creator-signed set lives in: beside that vault's other state. */
function setFile(dataDir, vaultId) {
  if (typeof dataDir !== 'string' || !dataDir || !HEX32.test(vaultId)) throw new Error('Invalid invite grant set');
  return require('node:path').join(dataDir, `${vaultId}.grants.json`);
}

/** The local private copy: beside the vault secrets, mode 0600, atomically written. */
async function saveSet(file, set) {
  if (!set || typeof set !== 'object' || Array.isArray(set)) throw new Error('Invalid invite grant set');
  await writePrivateJson(file, set, MAX_FILE_BYTES);
  return set;
}

/** The stored set exactly as written (signature included), or null when there is none. */
async function loadRawSet(file) {
  const raw = await readPrivateJson(file, 'shared-vault grant set', MAX_FILE_BYTES);
  return raw && Object.keys(raw).length ? raw : null;
}

/** The stored set, or null when there is none; a file that is not the creator's set throws. */
async function loadSet(file, { vaultId, publicKey } = {}) {
  const raw = await loadRawSet(file);
  if (!raw) return null;
  const set = verifySet(raw, { vaultId, publicKey });
  if (!set) throw new Error('The stored invite grant set is not signed by the vault creator');
  return set;
}

/** A fingerprint for logs and status lines — never a secret, never the grants themselves. */
function setFingerprint(set) {
  if (!set || !Array.isArray(set.grants)) return null;
  return createHash('sha256').update(canonical(set.grants)).digest('hex').slice(0, 16);
}

module.exports = {
  signSet, verifySet, accept, revoked, rosterGrants, saveSet, loadSet, loadRawSet, setFingerprint, validGrants, setFile,
  LABEL, FIELDS, MAX_GRANTS, MAX_SET_BYTES, MAX_FILE_BYTES,
};
