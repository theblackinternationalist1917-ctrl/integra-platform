'use strict';
/*
 * Handing the vault's administration to someone else, without copying its secret key.
 *
 * A vault's identity is its first administration key (keys.vaultIdFor). Authority moves along a chain of
 * transfers: each link names the next key, the member device that will hold it, and the heads the outgoing
 * authority had signed (how far its key changes, administrator designations, grant lists and continuation choices had got). The link
 * is signed by the outgoing key; the successor signs an acceptance with the new key (it holds the secret) and
 * with its device key, and its receipt says it has the vault state those heads name — so a transfer cannot
 * finalise to a device that is missing what it is taking over.
 *
 *   generation 0  the vault's first key
 *   generation n  the key named by link n, signed by generation n-1
 *
 * Everything signed before a transfer stays readable: a retired key's key change, designation, grant list or
 * continuation choice verifies only if its number is no later than the heads the transfer recorded, so the old authority cannot
 * create new valid administrative actions, and nobody can sign a competing history at a later number.
 * Credentials the retired key signed (tickets, the old creator's own admission) still read, but admit no *new*
 * device (roster.js). Two different links for one generation are a fork: refused until the creator resolves it.
 *
 * The chain is carried on the vault's root-key Buffer as `.authority`, so every verifier that is handed the key
 * is handed the chain; a Buffer without one is a vault that has never transferred and verifies as before.
 */
const crypto = require('node:crypto');
const { sign, verify } = require('./keys');

const TRANSFER = 'integra/authority-transfer/v1', ACCEPT = 'integra/authority-accept/v1';
const HEX32 = /^[0-9a-f]{32}$/, DEVICE = /^[0-9a-f]{64}$/, SIG = /^[0-9a-f]{128}$/, HASH = /^[0-9a-f]{64}$/;
const MAX_LINKS = 32;
const KINDS = ['rotation', 'grants', 'roles', 'recovery'];
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const counter = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff;

const heads = (h) => KINDS.map((k) => h?.[k]);
const transferBytes = (t) => Buffer.from(JSON.stringify([TRANSFER, t.vault, t.generation, t.from, t.to, t.successor, ...heads(t.heads), t.previous]));
const linkHash = (link) => sha(Buffer.concat([transferBytes(link.transfer), Buffer.from(link.transfer.sig, 'hex')]));
const acceptBytes = (hash, receipt) => Buffer.from(JSON.stringify([ACCEPT, hash, ...heads(receipt)]));

/** What the outgoing authority has signed so far: the heads a successor must already hold. */
function currentHeads({ rotation = 0, grants = 0, roles = 0, recovery = 0 } = {}) { return { rotation, grants, roles, recovery }; }

/** The outgoing authority's signed transfer. `previous` is the last link's hash (or the root key's, for the first). */
function makeTransfer({ vault, generation, from, to, successor, heads: h, previous, fromSecret }) {
  const t = { v: 1, vault, generation, from: from.toString('hex'), to: to.toString('hex'), successor, heads: currentHeads(h), previous, sig: '' };
  t.sig = sign(transferBytes(t), fromSecret).toString('hex');
  return t;
}

/** The successor's acceptance: its new key and its device both sign, and its receipt says what it already holds. */
function makeAcceptance(transfer, { toSecret, deviceSecret, receipt }) {
  const hash = sha(Buffer.concat([transferBytes(transfer), Buffer.from(transfer.sig, 'hex')]));
  const body = acceptBytes(hash, currentHeads(receipt));
  return { v: 1, transfer: hash, receipt: currentHeads(receipt), keySig: sign(body, toSecret).toString('hex'), deviceSig: sign(body, deviceSecret).toString('hex') };
}

/** Throws unless `link` is a valid next link after a chain whose head key is `headKey` at `generation - 1`. */
function checkLink(link, { vault, headKey, generation, previous, revoked, member }) {
  const t = link?.transfer, a = link?.acceptance;
  if (!t || !a || t.v !== 1 || a.v !== 1 || t.vault !== vault || t.generation !== generation || t.previous !== previous) throw new Error('Bad authority link');
  const recovered = link.recovery !== undefined; // authorised by a quorum of members, not by the outgoing key (quorumCrypto.js)
  if (!HEX32.test(t.vault) || !DEVICE.test(t.from) || !DEVICE.test(t.to) || !DEVICE.test(t.successor) || (recovered ? t.sig !== '' : !SIG.test(t.sig)) || !HASH.test(t.previous)) throw new Error('Bad authority link');
  if (!KINDS.every((k) => counter(t.heads?.[k]) && counter(a.receipt?.[k]))) throw new Error('Bad authority link');
  if (t.from !== headKey.toString('hex') || t.to === t.from) throw new Error('A transfer that does not follow the vault’s current authority');
  if (recovered) require('./quorumCrypto').checkRecovery(link.recovery, { vault, headKey, previous, transfer: t, revoked, member });
  else if (!verify(Buffer.from(t.sig, 'hex'), transferBytes(t), headKey)) throw new Error('A transfer not signed by the vault’s current authority');
  const hash = linkHash(link);
  if (a.transfer !== hash || !SIG.test(a.keySig) || !SIG.test(a.deviceSig)) throw new Error('Bad authority acceptance');
  const body = acceptBytes(hash, a.receipt);
  if (!verify(Buffer.from(a.keySig, 'hex'), body, Buffer.from(t.to, 'hex')) || !verify(Buffer.from(a.deviceSig, 'hex'), body, Buffer.from(t.successor, 'hex'))) throw new Error('The successor did not accept this transfer');
  if (!KINDS.every((k) => a.receipt[k] >= t.heads[k])) throw new Error('The successor does not yet hold the vault state it would take over');
  return hash;
}

/** The authority a root key and its links make, or throws. `keys[n]` is generation n's key; `heads[n]` is what generation n-1 had signed. */
function build(root, vault, links = [], context = {}) {
  if (!Array.isArray(links) || links.length > MAX_LINKS) throw new Error('Bad authority chain');
  const authority = { keys: [Buffer.from(root)], heads: [null], hashes: [sha(Buffer.from(root))], links: [] };
  for (const link of links) extend(authority, vault, link, context);
  return authority;
}

/** Add the next link in place; throws on a fork (a different link for a generation already held). */
function extend(authority, vault, link, context = {}) {
  const generation = authority.keys.length;
  const held = authority.links[(link?.transfer?.generation ?? generation) - 1];
  if (held) {
    if (linkHash(held) === linkHash(link)) return false;
    throw new Error(`Two successors for authority generation ${link.transfer.generation}`);
  }
  const hash = checkLink(link, { vault, headKey: authority.keys[generation - 1], generation, previous: authority.hashes[generation - 1], ...context });
  authority.keys.push(Buffer.from(link.transfer.to, 'hex'));
  authority.heads.push({ ...link.transfer.heads });
  authority.hashes.push(hash);
  authority.links.push(link);
  return true;
}

/** Attach (or replace) the chain a root-key Buffer carries. Returns the Buffer. */
function attach(root, authority) { Object.defineProperty(root, 'authority', { value: authority, configurable: true, writable: true, enumerable: false }); return root; }

const headKey = (pub) => (pub?.authority ? pub.authority.keys[pub.authority.keys.length - 1] : pub);
const generationOf = (pub) => (pub?.authority ? pub.authority.keys.length - 1 : 0);

/**
 * The generation of the key that signed `message` as an artifact of `kind` numbered `n`, or -1. A buffer with no
 * chain is the vault's only key. Otherwise the newest key always counts; a retired key counts for its own
 * credentials (`credential`) and for numbered artifacts only up to the heads recorded when it handed over.
 */
function verifyFor(pub, kind, n, sig, message) {
  const chain = pub?.authority;
  if (!chain) return verify(sig, message, pub) ? 0 : -1;
  const top = chain.keys.length - 1;
  for (let g = top; g >= 0; g--) {
    if (!verify(sig, message, chain.keys[g])) continue;
    if (g === top || kind === 'credential') return g;
    return counter(n) && n <= chain.heads[g + 1][kind] ? g : -1;
  }
  return -1;
}

module.exports = { makeTransfer, makeAcceptance, currentHeads, build, extend, attach, verifyFor, headKey, generationOf, linkHash, checkLink, KINDS, MAX_LINKS };
