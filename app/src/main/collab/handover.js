'use strict';
/*
 * Handing a vault's administration to another member (authorityChain.js says what a link is and what it keeps).
 *
 *   creator   ask       the chosen member: "will you take it?"            (it makes a new administration key)
 *   member    offer     its new public key, and a receipt of the vault state it already holds
 *   creator   propose   a transfer signed by the outgoing key, naming that key and member and the heads signed so far
 *   member    accept    the transfer, signed with the new key and its device key
 *   creator   finalise  the chain is saved and sent to everyone; the creator's device drops the old secret key
 *
 * The new secret key is made on the successor and never travels. It is kept (secrets.js `pendingAuthority`)
 * before it is offered, so an interrupted handover resumes with the same key; and `settle` makes whichever device
 * holds a key that the chain does or does not name finish what the chain says, on every start. The chain is
 * relayed like the grant list: before AUTH, because it is verifiable from the vault's first key alone.
 */
const path = require('node:path');
const keys = require('./keys');
const chain = require('./authorityChain');
const { admitByAdmin } = require('./admission');
const { readPrivateJson, writePrivateJson } = require('./privateFile');

const MAX_FILE = 256 * 1024;
const OFFER_MS = 10 * 60 * 1000;
const hex = (b) => b.toString('hex');
const file = (shared) => path.join(shared.dataDir, `${shared.id}.authority.json`);
const links = (shared) => shared.adminPublicKey.authority?.links || [];

/** The chain this vault has, from disk, attached to its root key before anything reads a creator signature. */
async function load(shared) {
  const saved = await readPrivateJson(file(shared), 'authority chain', MAX_FILE).catch(() => ({}));
  try { chain.attach(shared.adminPublicKey, chain.build(shared.adminPublicKey, shared.id, saved.links || [])); }
  catch { chain.attach(shared.adminPublicKey, chain.build(shared.adminPublicKey, shared.id, [])); }
}

/** How far each kind of authority-signed record has got here: what a successor must already hold. */
function heads(shared) {
  return chain.currentHeads({ rotation: shared.epoch, grants: shared.grantSet?.generation || 0, roles: shared.permissions?.roles?.epoch || 0, recovery: shared.continuation || 0 });
}

const payload = (shared) => (links(shared).length ? Buffer.from(JSON.stringify({ links: links(shared) })) : null);

/** An AUTHORITY or HANDOVER frame. Throws, which ends the connection, for anything that is not a valid next step. */
function receive(shared, bytes, peer, type, header) {
  if (type === 'HANDOVER') return step(shared, peer, header, bytes);
  let raw; try { raw = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { throw new Error('Bad authority chain'); }
  if (!Array.isArray(raw?.links)) throw new Error('Bad authority chain');
  return accept(shared, raw.links);
}

/** Take links that extend the held chain: saved, verified in full, sent on, and the secret keys settled to match. */
function accept(shared, incoming) {
  const run = async () => {
    const held = shared.adminPublicKey.authority;
    const next = { keys: [...held.keys], heads: [...held.heads], hashes: [...held.hashes], links: [...held.links] };
    let changed = false;
    const context = { revoked: (d) => shared.roster.isRevoked(d) }; // a recovery counts no signature from a member who has been removed
    for (const link of incoming) changed = chain.extend(next, shared.id, link, context) || changed; // a bad or competing link throws and changes nothing
    if (!changed) return false;
    await writePrivateJson(file(shared), { v: 1, links: next.links }, MAX_FILE);
    chain.attach(shared.adminPublicKey, next);
    shared.roster.refreshAuthority();
    const bytes = payload(shared);
    for (const peer of shared.peers) if (peer.authed && peer.grantsVersion === 1) peer.sendGrant('AUTHORITY', {}, bytes);
    shared.emit('authority', { generation: next.keys.length - 1 });
    await settle(shared);
    return true;
  };
  shared.authorityChain = (shared.authorityChain || Promise.resolve()).then(run, run);
  return shared.authorityChain;
}

/** Make this device's keys agree with the chain: the successor takes its key up, a retired holder lets go of its own. */
async function settle(shared) {
  if (!shared.secrets) return;
  const head = hex(chain.headKey(shared.adminPublicKey));
  const secret = await shared.secrets.vault(shared.id);
  if (!secret) return;
  const mine = secret.adminSecretKey ? hex(secret.adminSecretKey.subarray(32)) : null;
  const waiting = secret.pendingAuthority ? hex(secret.pendingAuthority.subarray(32)) : null;
  if (waiting === head && mine !== head) {
    const cred = admitByAdmin(shared.id, secret.pendingAuthority, shared.device.publicKey);
    await shared.secrets.setVault(shared.id, { ...secret, adminSecretKey: secret.pendingAuthority, pendingAuthority: null, cred });
    shared.adminSecretKey = secret.pendingAuthority; if (shared.permissions) shared.permissions.adminSecretKey = secret.pendingAuthority;
    shared.credential = cred; if (shared.permissions) shared.permissions.credential = cred;
    shared.emit('authority', { took: true });
    await becomeCreator(shared);
  } else if (mine && mine !== head) {
    await shared.secrets.setVault(shared.id, { ...secret, adminSecretKey: null });
    shared.adminSecretKey = null; if (shared.permissions) shared.permissions.adminSecretKey = null;
    shared.emit('authority', { gave: true });
  }
}

/** The successor says so in the vault's signed roles (the old creator becomes an ordinary member) and shows its new admission. */
async function becomeCreator(shared) {
  try {
    const me = hex(shared.device.publicKey);
    const roles = shared.permissions?.roles;
    if (roles?.creator === me) { shared.retryAnnounce?.(); return; }
    await shared.changePermissions({ creator: me, admins: (roles?.admins || []).filter((d) => d !== me), handover: true });
    if (shared.runtime?.alias) shared.announce(shared.runtime.alias.name, shared.runtime.alias.color);
  } catch { shared.once('permission', () => becomeCreator(shared)); }
}

// --- the exchange -------------------------------------------------------------------------------------

/** The creator's side: ask `device` to take over. Resolves when the chain is saved; rejects if it cannot finish. */
function start(shared, device) {
  if (!shared.adminSecretKey || !shared.permissions?.isCreator) throw new Error('Only the vault’s creator can hand it over');
  if (shared.handoverPending) throw new Error('A handover is already in progress');
  const member = shared.roster.entry(device);
  const peer = [...shared.peers].find((p) => p.authed && p.device === device && p.grantsVersion === 1);
  if (!member || member.creator || shared.roster.isRevoked(device, member.ticket)) throw new Error('Choose another member of this vault');
  if (!peer) throw new Error('That member has to be online, with the newest Integra, to take over');
  if (shared.authorityConflict) throw new Error('Repair the conflicting key changes before handing the vault over');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('That member did not finish taking over. Nothing changed; try again when they are online.')), OFFER_MS);
    timer.unref?.();
    const finish = (error, value) => { clearTimeout(timer); shared.handoverPending = null; error ? reject(error) : resolve(value); };
    shared.handoverPending = { device, finish, heads: heads(shared) };
    peer.sendGrant('HANDOVER', { op: 'ask', heads: shared.handoverPending.heads }, Buffer.alloc(0));
  });
}

async function step(shared, peer, header, bytes) {
  if (!peer?.authed) throw new Error('Spoke before proving the vault key');
  const me = hex(shared.device.publicKey);
  if (header.op === 'ask') {
    if (!shared.roster.entry(peer.device)?.creator) throw new Error('Only the vault’s creator can hand it over');
    const secret = await shared.secrets.vault(shared.id);
    let pair = secret.pendingAuthority ? { secretKey: secret.pendingAuthority, publicKey: secret.pendingAuthority.subarray(32) } : keys.newSigningPair();
    if (!secret.pendingAuthority) await shared.secrets.setVault(shared.id, { ...secret, pendingAuthority: pair.secretKey }); // durable before it is offered
    peer.sendGrant('HANDOVER', { op: 'offer', to: hex(pair.publicKey), receipt: heads(shared) }, Buffer.alloc(0));
  } else if (header.op === 'offer') {
    const wait = shared.handoverPending;
    if (!wait || wait.device !== peer.device) throw new Error('Unexpected handover answer');
    const current = shared.adminPublicKey.authority;
    if (!chain.KINDS.every((k) => Number.isSafeInteger(header.receipt?.[k]) && header.receipt[k] >= wait.heads[k])) { wait.finish(new Error('That member does not have the latest vault state yet. Try again once they have synced.')); return; }
    const transfer = chain.makeTransfer({ vault: shared.id, generation: current.keys.length, from: chain.headKey(shared.adminPublicKey), to: Buffer.from(String(header.to), 'hex'), successor: peer.device, heads: wait.heads, previous: current.hashes[current.hashes.length - 1], fromSecret: shared.adminSecretKey });
    wait.transfer = transfer;
    peer.sendGrant('HANDOVER', { op: 'propose' }, Buffer.from(JSON.stringify(transfer)));
  } else if (header.op === 'propose') {
    const transfer = JSON.parse(Buffer.from(bytes).toString('utf8'));
    const secret = await shared.secrets.vault(shared.id);
    if (!secret.pendingAuthority || transfer.successor !== me || transfer.to !== hex(secret.pendingAuthority.subarray(32)) || !shared.roster.entry(peer.device)?.creator) throw new Error('That is not a handover this device asked for');
    const acceptance = chain.makeAcceptance(transfer, { toSecret: secret.pendingAuthority, deviceSecret: shared.device.secretKey, receipt: heads(shared) });
    peer.sendGrant('HANDOVER', { op: 'accept' }, Buffer.from(JSON.stringify({ acceptance })));
  } else if (header.op === 'accept') {
    const wait = shared.handoverPending;
    if (!wait?.transfer || wait.device !== peer.device) throw new Error('Unexpected handover answer');
    try { await accept(shared, [{ transfer: wait.transfer, acceptance: JSON.parse(Buffer.from(bytes).toString('utf8')).acceptance }]); wait.finish(null, { generation: chain.generationOf(shared.adminPublicKey) }); }
    catch (error) { wait.finish(error); }
  } else throw new Error('Unknown handover message');
}

/** Nothing authority-signed may change while a handover is in flight. */
function assertIdle(shared) { if (shared.handoverPending) throw new Error('A handover is in progress. Wait for it to finish.'); }

module.exports = { load, payload, receive, accept, settle, start, assertIdle, heads };
