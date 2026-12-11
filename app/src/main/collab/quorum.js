'use strict';
/*
 * Recovery by quorum, the flows (quorumCrypto.js says what is signed and checked).
 *
 * Enrolling: the creator picks at least three members and how many (at least two) must agree. Each member's device
 * confirms it holds the policy; only when all have is the recovery active, and it is kept on every member.
 * Recovering, when the creator's device is gone: a member asks to take the vault over (it makes its own key); the
 * recovery members each see the request and approve it by hand — no device signs a recovery on its own — and when
 * enough have, the successor assembles the quorum's signatures into a chain link and the vault moves to its key.
 * There is no one-person path: a vault whose recovery members have fallen below the quorum stays as it is.
 */
const crypto = require('node:crypto');
const path = require('node:path');
const keys = require('./keys');
const chain = require('./authorityChain');
const q = require('./quorumCrypto');
const { readPrivateJson, writePrivateJson } = require('./privateFile');

const OFFER_MS = 10 * 60 * 1000, MAX_FILE = 128 * 1024;
const hex = (b) => b.toString('hex');
const file = (shared) => path.join(shared.dataDir, `${shared.id}.quorum.json`);
const head = (shared) => shared.adminPublicKey.authority.hashes.at(-1);
const me = (shared) => hex(shared.device.publicKey);

async function load(shared) {
  const saved = await readPrivateJson(file(shared), 'recovery policy', MAX_FILE).catch(() => ({}));
  shared.quorum = null;
  try { if (saved.policy) { q.checkConfirmations(saved.policy, saved.confirmations); shared.quorum = { policy: saved.policy, confirmations: saved.confirmations }; } } catch { /* unreadable: not enrolled */ }
  shared.recoveryRequests = new Map();
}

const save = (shared, value) => writePrivateJson(file(shared), value, MAX_FILE).then(() => { shared.quorum = value.policy ? value : null; });

/** The recovery set as this device sees it. `valid`: made under the authority now in force. `reachable`: members who could still sign. */
function status(shared) {
  const r = shared.quorum, wait = shared.quorumPending;
  if (!r) return { active: false, pending: wait ? { have: Object.keys(wait.confirmations).length, of: wait.policy.members.length } : null, requests: requests(shared) };
  const live = r.policy.members.filter((d) => !shared.roster.isRevoked(d));
  return { active: true, valid: r.policy.authority === head(shared), members: r.policy.members, threshold: r.policy.threshold,
    reachable: live.length >= r.policy.threshold, mine: r.policy.members.includes(me(shared)), requests: requests(shared) };
}
const usable = (shared) => { const s = status(shared); return s.active && s.valid && s.reachable; };

function requests(shared) { return [...(shared.recoveryRequests || new Map()).values()].map(({ id, from, at, alias }) => ({ id, from, at, alias })); }

/** The creator enrols recovery members. Resolves when every one has confirmed; rejects if they do not in time. */
function enroll(shared, devices, threshold) {
  if (!shared.adminSecretKey || !shared.permissions?.isCreator) throw new Error('Only the vault’s creator can set up recovery');
  const policy = q.makePolicy({ vault: shared.id, members: devices, threshold, authority: head(shared), secret: shared.adminSecretKey });
  for (const d of policy.members) {
    const m = shared.roster.entry(d);
    if (!m || shared.roster.isRevoked(d, m.ticket)) throw new Error('Recovery members must be members of this vault');
  }
  if (shared.quorumPending) throw new Error('Recovery is already being set up');
  return new Promise((resolve, reject) => {
    const finish = (error, value) => { clearTimeout(timer); shared.off('peers', ask); shared.quorumPending = null; error ? reject(error) : resolve(value); };
    const timer = setTimeout(() => finish(new Error('Not every recovery member confirmed. Nothing changed; try again when they are online.')), OFFER_MS);
    timer.unref?.();
    const wait = shared.quorumPending = { policy, confirmations: {}, finish };
    // Asked of each member now connected, and of each that connects while the enrolment is open.
    const asked = new Set();
    const ask = () => { const here = new Set([...shared.peers].filter((p) => p.authed).map((p) => p.device)); for (const d of asked) if (!here.has(d)) asked.delete(d); // a dropped connection loses what was on it: ask again when it returns
      for (const peer of shared.peers) if (peer.authed && peer.grantsVersion === 1 && policy.members.includes(peer.device) && !asked.has(peer.device)) { asked.add(peer.device); peer.sendGrant('QUORUM', { op: 'policy', policy }, Buffer.alloc(0)); } };
    shared.on('peers', ask); ask();
    if (policy.members.includes(me(shared))) wait.confirmations[me(shared)] = keys.sign(q.confirmBytes(q.policyHash(policy), me(shared)), shared.device.secretKey).toString('hex');
    void wait;
  });
}

/** A QUORUM frame from an authenticated member. */
async function receive(shared, peer, header, bytes) {
  if (!peer?.authed) throw new Error('Spoke before proving the vault key');
  const op = header.op, from = peer.device;
  if (op === 'policy') {
    if (!shared.roster.entry(from)?.creator) throw new Error('Only the vault’s creator can set up recovery');
    q.checkPolicy(header.policy, { vault: shared.id, authorityKey: chain.headKey(shared.adminPublicKey), head: head(shared) });
    if (!header.policy.members.includes(me(shared))) return;
    const sig = keys.sign(q.confirmBytes(q.policyHash(header.policy), me(shared)), shared.device.secretKey).toString('hex');
    peer.sendGrant('QUORUM', { op: 'confirm', policy: q.policyHash(header.policy), sig }, Buffer.alloc(0));
  } else if (op === 'confirm') {
    const wait = shared.quorumPending;
    if (!wait || !shared.adminSecretKey || q.policyHash(wait.policy) !== header.policy || !wait.policy.members.includes(from)) return;
    if (!keys.verify(Buffer.from(String(header.sig), 'hex'), q.confirmBytes(header.policy, from), peer.remoteKey)) throw new Error('A confirmation that member did not sign');
    wait.confirmations[from] = header.sig;
    if (wait.policy.members.every((d) => wait.confirmations[d])) {
      try { await save(shared, { v: 1, policy: wait.policy, confirmations: wait.confirmations }); announce(shared); wait.finish(null, status(shared)); } catch (error) { wait.finish(error); }
    }
  } else if (op === 'announce') {
    if (!shared.roster.entry(from)?.creator) return;
    q.checkPolicy(header.policy, { vault: shared.id, authorityKey: chain.headKey(shared.adminPublicKey), head: head(shared) });
    q.checkConfirmations(header.policy, header.confirmations);
    await save(shared, { v: 1, policy: header.policy, confirmations: header.confirmations });
    shared.emit('recovery');
  } else if (op === 'propose') {
    await onPropose(shared, peer, header.proposal);
  } else if (op === 'sign') {
    await onSign(shared, peer, header, bytes);
  } else throw new Error('Unknown recovery message');
}

function announce(shared) {
  const r = shared.quorum;
  for (const peer of shared.peers) if (r && peer.authed && peer.grantsVersion === 1) peer.sendGrant('QUORUM', { op: 'announce', policy: r.policy, confirmations: r.confirmations }, Buffer.alloc(0));
}

// --- recovering ---------------------------------------------------------------------------------------------

/** A member asks to take the vault over. Resolves once the chain moves to its key. */
async function recover(shared) {
  if (shared.recoveryPending) throw new Error('A recovery is already in progress');
  if (!usable(shared)) throw new Error('This vault has no recovery set up that can be used now');
  if (shared.adminSecretKey) throw new Error('This device already holds the vault’s administration');
  const secret = await shared.secrets.vault(shared.id);
  const pair = secret.pendingAuthority ? { secretKey: secret.pendingAuthority, publicKey: secret.pendingAuthority.subarray(32) } : keys.newSigningPair();
  if (!secret.pendingAuthority) await shared.secrets.setVault(shared.id, { ...secret, pendingAuthority: pair.secretKey }); // durable before it is proposed
  const authority = shared.adminPublicKey.authority;
  const proposal = { vault: shared.id, previous: head(shared), nonce: crypto.randomBytes(16).toString('hex'), to: hex(pair.publicKey), successor: me(shared),
    generation: authority.keys.length, heads: require('./handover').heads(shared) };
  return new Promise((resolve, reject) => {
    const finish = (error, value) => { clearTimeout(timer); clearInterval(again); shared.off('peers', ask); shared.recoveryPending = null; error ? reject(error) : resolve(value); };
    const timer = setTimeout(() => finish(new Error('Not enough recovery members approved in time. Nothing changed.')), OFFER_MS);
    timer.unref?.();
    const wait = shared.recoveryPending = { proposal, signatures: {}, finish, secret: pair.secretKey };
    const policy = shared.quorum.policy;
    if (policy.members.includes(me(shared))) wait.signatures[me(shared)] = keys.sign(q.proposalBytes({ ...proposal, policy: q.policyHash(policy) }), shared.device.secretKey).toString('hex');
    // Asked of every member now connected, and of each that connects while the request is open.
    // Asked of every connected member, again every few seconds, and when one connects: a request is idempotent (its nonce) and
    // a frame on a connection that was dropping is lost, so it is repeated until the recovery finishes.
    const ask = () => { for (const peer of shared.peers) if (peer.authed && peer.grantsVersion === 1) peer.sendGrant('QUORUM', { op: 'propose', proposal }, Buffer.alloc(0)); };
    const again = setInterval(ask, 2500); again.unref?.();
    shared.on('peers', ask); ask();
    assemble(shared).catch((error) => finish(error));
  });
}

/** A request to take the vault over, held for a person to approve: no device signs one by itself. */
async function onPropose(shared, peer, proposal) {
  const r = shared.quorum;
  if (!usable(shared) || !r.policy.members.includes(me(shared))) return;
  const ok = proposal && proposal.vault === shared.id && proposal.previous === head(shared) && proposal.generation === shared.adminPublicKey.authority.keys.length
    && proposal.successor === peer.device && /^[0-9a-f]{32}$/.test(String(proposal.nonce)) && /^[0-9a-f]{64}$/.test(String(proposal.to));
  const member = shared.roster.entry(peer.device);
  if (!ok || !member || shared.roster.isRevoked(peer.device, member.ticket)) throw new Error('That recovery request is not for this vault’s current authority');
  const fields = { vault: proposal.vault, previous: proposal.previous, nonce: proposal.nonce, to: proposal.to, successor: proposal.successor, generation: proposal.generation, heads: chain.currentHeads(proposal.heads) };
  shared.recoveryRequests.set(proposal.nonce, { id: proposal.nonce, proposal: fields, from: peer.device, alias: member.member?.alias || 'A member', at: Date.now() });
  shared.emit('recovery');
}

/** A person approves a request: this device signs that exact action and sends it back. */
function approve(shared, id) {
  const request = shared.recoveryRequests?.get(id);
  if (!request || !usable(shared) || request.proposal.previous !== head(shared)) throw new Error('That request is no longer current');
  const sig = keys.sign(q.proposalBytes({ ...request.proposal, policy: q.policyHash(shared.quorum.policy) }), shared.device.secretKey).toString('hex');
  const peer = [...shared.peers].find((p) => p.authed && p.device === request.from);
  if (!peer) throw new Error('The member asking is not online');
  peer.sendGrant('QUORUM', { op: 'sign', nonce: id, sig }, Buffer.alloc(0));
  shared.recoveryRequests.delete(id);
  shared.emit('recovery');
}
const deny = (shared, id) => { shared.recoveryRequests?.delete(id); shared.emit('recovery'); };

async function onSign(shared, peer, header) {
  const wait = shared.recoveryPending, r = shared.quorum;
  if (!wait || !r || header.nonce !== wait.proposal.nonce || !r.policy.members.includes(peer.device)) return;
  const body = q.proposalBytes({ ...wait.proposal, policy: q.policyHash(r.policy) });
  if (!keys.verify(Buffer.from(String(header.sig), 'hex'), body, peer.remoteKey)) throw new Error('A signature that member did not make');
  wait.signatures[peer.device] = header.sig;
  await assemble(shared);
}

/** With enough signatures, make the link and let the chain take it (it checks everything again, for everyone). */
async function assemble(shared) {
  const wait = shared.recoveryPending, r = shared.quorum;
  if (!wait || wait.assembling) return;
  const revoked = (d) => shared.roster.isRevoked(d);
  if (q.countSigners(r.policy, { ...wait.proposal }, wait.signatures, revoked) < r.policy.threshold) return;
  wait.assembling = true;
  try {
    const p = wait.proposal, transfer = { v: 1, vault: p.vault, generation: p.generation, from: hex(chain.headKey(shared.adminPublicKey)), to: p.to, successor: p.successor, heads: p.heads, previous: p.previous, sig: '' };
    const acceptance = chain.makeAcceptance(transfer, { toSecret: wait.secret, deviceSecret: shared.device.secretKey, receipt: p.heads });
    const link = { transfer, acceptance, recovery: { nonce: p.nonce, policy: r.policy, confirmations: r.confirmations, signatures: wait.signatures } };
    await require('./handover').accept(shared, [link]);
    wait.finish(null, { generation: chain.generationOf(shared.adminPublicKey) });
  } catch (error) { wait.finish(error); }
}

module.exports = { load, status, usable, enroll, receive, recover, approve, deny, announce };
