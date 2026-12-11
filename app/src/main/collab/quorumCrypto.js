'use strict';
/*
 * Recovery by quorum: the signed records, and how each is checked. No flows, no storage (quorum.js has those).
 *
 *   policy         the current authority key signs: who the recovery members are, how many must agree (at least
 *                  two, never fewer), and the authority head it was made under. A transfer of authority changes
 *                  the head, so a policy does not survive one: it is signed and confirmed again under the new key.
 *   confirmation   each member's own device signs that it holds the policy — a policy counts only when *every*
 *                  member has confirmed, so nobody is enrolled who cannot sign.
 *   proposal       members sign one exact action: this successor key and device, at this authority head, with
 *                  this nonce and these heads. The signatures authorise that and nothing else; they cannot be
 *                  replayed after the chain has moved, reused for another successor, or counted twice.
 *
 * Nobody ever holds a reusable all-powerful secret: the successor makes its own key, and the quorum only
 * authorises that key. Fewer than a quorum remaining means no recovery — there is no one-person fallback.
 */
const crypto = require('node:crypto');
const { sign, verify } = require('./keys');

const POLICY = 'integra/recovery-policy/v1', CONFIRM = 'integra/recovery-confirm/v1', PROPOSAL = 'integra/recovery-proposal/v1';
const DEVICE = /^[0-9a-f]{64}$/, HASH = /^[0-9a-f]{64}$/, SIG = /^[0-9a-f]{128}$/, NONCE = /^[0-9a-f]{32}$/;
const MIN_MEMBERS = 3, MAX_MEMBERS = 16, MIN_THRESHOLD = 2;
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

const policyBytes = (p) => Buffer.from(JSON.stringify([POLICY, p.vault, p.threshold, p.members, p.authority]));
const policyHash = (p) => sha(Buffer.concat([policyBytes(p), Buffer.from(p.sig, 'hex')]));
const confirmBytes = (hash, device) => Buffer.from(JSON.stringify([CONFIRM, hash, device]));
const proposalBytes = ({ vault, policy, previous, nonce, to, successor, generation, heads }) =>
  Buffer.from(JSON.stringify([PROPOSAL, vault, policy, previous, nonce, to, successor, generation, ...Object.values(heads)]));

/** The authority key signs a policy for these members. Throws on anything below two-of-three. */
function makePolicy({ vault, members, threshold, authority, secret }) {
  const list = [...new Set(members)].sort();
  if (list.length < MIN_MEMBERS || list.length > MAX_MEMBERS || !list.every((d) => DEVICE.test(d))) throw new Error('Choose at least three recovery members');
  if (!Number.isSafeInteger(threshold) || threshold < MIN_THRESHOLD || threshold > list.length) throw new Error('A recovery needs at least two members to agree');
  const p = { v: 1, vault, threshold, members: list, authority, sig: '' };
  p.sig = sign(policyBytes(p), secret).toString('hex');
  return p;
}

/** Throws unless `p` is a well-formed policy for `vault`, signed by `authorityKey`, made under `head`. */
function checkPolicy(p, { vault, authorityKey, head }) {
  if (!p || p.v !== 1 || p.vault !== vault || !HASH.test(p.authority) || !SIG.test(p.sig)) throw new Error('Bad recovery policy');
  if (!Array.isArray(p.members) || p.members.length < MIN_MEMBERS || p.members.length > MAX_MEMBERS || !p.members.every((d) => DEVICE.test(d))
    || JSON.stringify(p.members) !== JSON.stringify([...new Set(p.members)].sort())) throw new Error('Bad recovery policy');
  if (!Number.isSafeInteger(p.threshold) || p.threshold < MIN_THRESHOLD || p.threshold > p.members.length) throw new Error('A recovery needs at least two members to agree');
  if (!verify(Buffer.from(p.sig, 'hex'), policyBytes(p), authorityKey)) throw new Error('A recovery policy the vault’s authority did not sign');
  if (head !== undefined && p.authority !== head) throw new Error('That recovery policy was made under an earlier authority');
}

/** Every member has confirmed the policy with its own device key. */
function checkConfirmations(p, confirmations) {
  const hash = policyHash(p);
  for (const device of p.members) {
    const sig = confirmations?.[device];
    if (typeof sig !== 'string' || !SIG.test(sig) || !verify(Buffer.from(sig, 'hex'), confirmBytes(hash, device), Buffer.from(device, 'hex'))) throw new Error('A recovery member has not confirmed this policy');
  }
}

/** How many distinct, unrevoked members signed exactly this proposal. */
function countSigners(p, proposal, signatures, revoked = () => false) {
  const body = proposalBytes({ ...proposal, policy: policyHash(p) });
  let n = 0;
  for (const device of p.members) {
    const sig = signatures?.[device];
    if (typeof sig === 'string' && SIG.test(sig) && !revoked(device) && verify(Buffer.from(sig, 'hex'), body, Buffer.from(device, 'hex'))) n++;
  }
  return n;
}

/** The whole check for a recovery link's quorum part: policy, confirmations and enough signatures on this exact action. */
function checkRecovery(r, { vault, headKey, previous, transfer, revoked, member }) {
  if (!r || !NONCE.test(String(r.nonce))) throw new Error('Bad recovery');
  checkPolicy(r.policy, { vault, authorityKey: headKey, head: previous });
  checkConfirmations(r.policy, r.confirmations);
  if (member && !member(transfer.successor)) throw new Error('A recovery must hand the vault to one of its members');
  const proposal = { vault, previous, nonce: r.nonce, to: transfer.to, successor: transfer.successor, generation: transfer.generation, heads: transfer.heads };
  if (countSigners(r.policy, proposal, r.signatures, revoked) < r.policy.threshold) throw new Error('Not enough recovery members agreed');
}

module.exports = { makePolicy, checkPolicy, checkConfirmations, checkRecovery, countSigners, policyHash, policyBytes, confirmBytes, proposalBytes, MIN_MEMBERS, MIN_THRESHOLD, MAX_MEMBERS };
