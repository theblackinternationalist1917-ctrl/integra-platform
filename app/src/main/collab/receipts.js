'use strict';
/*
 * Replication receipts: what a device says it holds, signed by that device after the bytes are durable.
 *
 * A receipt names the vault, the key epoch, the authority it was made under (chain head, grant list, designation
 * epoch), a digest of the documents' durable state (the frontier), a digest of the file index (the manifest) and
 * a coverage count: notes and attachments held here out of the notes and attachments the index lists. It proves
 * what that device held when it signed — not that it still does, nor that it is the newest state anywhere.
 *
 * Members send theirs to each connected member when their stored state changes, and keep the latest they get.
 * From those, each device can say of another: connected, syncing (its frontier is not mine), in sync (it is), or
 * holding a complete offline copy (in sync, every note and every attachment held — a replica that has only the
 * index and the text is not a backup of the attachments). Advertising availability is advisory: nothing here
 * transfers ownership or authority.
 */
const crypto = require('node:crypto');
const path = require('node:path');
const keys = require('./keys');
const chain = require('./authorityChain');
const { readPrivateJson, writePrivateJson } = require('./privateFile');

const LABEL = 'integra/receipt/v1';
const HEX64 = /^[0-9a-f]{64}$/, SIG = /^[0-9a-f]{128}$/;
const MAX_BYTES = 8 * 1024, MAX_FILE = 2 * 1024 * 1024, KEEP = 512;
const sha = (value) => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const pair = (a) => Array.isArray(a) && a.length === 2 && a.every((n) => Number.isSafeInteger(n) && n >= 0) && a[0] <= a[1];

/** The documents' durable frontier, the index manifest and how much of the vault this device holds, from what is stored now. */
function state(shared) {
  const digest = shared.store.digest(), live = shared.docs.live();
  const notes = live.filter(([, e]) => e.kind === 'text'), blobs = live.filter(([, e]) => e.kind === 'blob');
  return {
    frontier: sha(Object.entries(digest).sort(([a], [b]) => (a < b ? -1 : 1))),
    manifest: sha(live.map(([id, e]) => [id, e.kind, e.hash || '']).sort(([a], [b]) => (a < b ? -1 : 1))),
    coverage: { notes: [notes.filter(([id]) => Object.hasOwn(digest, id)).length, notes.length],
      blobs: [blobs.filter(([id, e]) => e.hash && shared.store.synced(id)?.hash === e.hash).length, blobs.length] },
  };
}

const authority = (shared) => sha([chain.generationOf(shared.adminPublicKey), shared.adminPublicKey.authority?.hashes.at(-1) || '', shared.grantSet?.generation || 0, shared.permissions?.roles?.epoch || 0]);
const body = (r) => Buffer.from(JSON.stringify([LABEL, r.vault, r.device, r.epoch, r.authority, r.frontier, r.manifest, r.coverage.notes, r.coverage.blobs, r.at]));

/** This device's receipt: made from state that is flushed first, so it never claims bytes that are not on disk. */
async function make(shared) {
  await shared.store.flush();
  const s = state(shared);
  const receipt = { v: 1, vault: shared.id, device: shared.device.publicKey.toString('hex'), epoch: shared.epoch, authority: authority(shared),
    frontier: s.frontier, manifest: s.manifest, coverage: s.coverage, at: Math.floor(Date.now() / 1000), sig: '' };
  receipt.sig = keys.sign(body(receipt), shared.device.secretKey).toString('hex');
  return receipt;
}

/** The receipt when it is well formed and signed by `device` for `vault`, else null. */
function verify(raw, { vault, device }) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.v !== 1 || raw.vault !== vault || raw.device !== device) return null;
  if (!HEX64.test(raw.authority) || !HEX64.test(raw.frontier) || !HEX64.test(raw.manifest) || !SIG.test(raw.sig)) return null;
  if (!Number.isSafeInteger(raw.epoch) || raw.epoch < 0 || !Number.isSafeInteger(raw.at) || raw.at < 0 || !pair(raw.coverage?.notes) || !pair(raw.coverage?.blobs)) return null;
  return keys.verify(Buffer.from(raw.sig, 'hex'), body(raw), Buffer.from(device, 'hex')) ? raw : null;
}

const held = (shared) => (shared.receipts ||= { latest: new Map(), timer: null, saving: null });
const file = (shared) => path.join(shared.dataDir, `${shared.id}.receipts.json`);

/** The last receipts seen, from disk, and the hooks that send this device's own when its stored state changes. */
async function load(shared) {
  const saved = await readPrivateJson(file(shared), 'receipts', MAX_FILE).catch(() => ({}));
  for (const [device, row] of Object.entries(saved.latest || {})) {
    const receipt = HEX64.test(device) && verify(row?.receipt, { vault: shared.id, device });
    if (receipt) held(shared).latest.set(device, { receipt, seenAt: Number(row.seenAt) || 0, matched: row.matched === true });
  }
  const again = () => schedule(shared);
  shared.on('peers', again); shared.on('doc', again);
}

function schedule(shared) {
  const mine = held(shared);
  if (mine.timer || shared.stopping) return;
  mine.timer = setTimeout(async () => {
    mine.timer = null;
    try { await announce(shared); } catch { /* receipts are advisory: a failed one is made again at the next change */ }
  }, 3000);
  mine.timer.unref?.();
}

/** Send this device's receipt to every connected member that reads them. */
async function announce(shared) {
  const peers = [...shared.peers].filter((p) => p.authed && p.grantsVersion === 1 && p.policy?.ready);
  if (!peers.length || !shared.store) return;
  const bytes = Buffer.from(JSON.stringify(await make(shared)));
  for (const peer of peers) peer.sendGrant('RECEIPT', {}, bytes);
}

/** A RECEIPT frame: kept when it is that member's own, signed, for this vault. */
function receive(shared, peer, bytes) {
  if (!peer?.authed) throw new Error('Spoke before proving the vault key');
  if (bytes.length > MAX_BYTES) throw new Error('Bad receipt');
  let raw; try { raw = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { throw new Error('Bad receipt'); }
  const receipt = verify(raw, { vault: shared.id, device: peer.device });
  if (!receipt) throw new Error('A receipt that member did not sign');
  const mine = state(shared);
  const matched = receipt.frontier === mine.frontier && receipt.manifest === mine.manifest;
  const latest = held(shared).latest, before = latest.get(peer.device);
  if (before && before.receipt.at > receipt.at) return null; // an older receipt arriving late changes nothing
  latest.set(peer.device, { receipt, seenAt: Math.floor(Date.now() / 1000), matched });
  if (latest.size > KEEP) latest.delete(latest.keys().next().value);
  persist(shared);
  shared.emit('replicas', peer.device);
  return null;
}

function persist(shared) {
  const mine = held(shared);
  mine.saving = (mine.saving || Promise.resolve()).then(() => writePrivateJson(file(shared), { v: 1, latest: Object.fromEntries([...mine.latest].map(([d, r]) => [d, r])) }, MAX_FILE)).catch(() => {});
}

/**
 * What this device can say about `device`'s copy: `{ state, at, complete }`, or null when it has said nothing.
 * `state`: connected · syncing · verified · complete · offline (then `at` is the last receipt's time).
 */
function replica(shared, device) {
  if (!shared.store || device === shared.device.publicKey.toString('hex')) return null;
  const online = [...shared.peers].some((p) => p.authed && p.device === device);
  const row = held(shared).latest.get(device);
  if (!row) return online ? { state: 'connected' } : null;
  const { receipt } = row, mine = state(shared);
  const complete = receipt.coverage.notes[0] === receipt.coverage.notes[1] && receipt.coverage.blobs[0] === receipt.coverage.blobs[1];
  if (!online) return { state: 'offline', at: receipt.at, matched: row.matched, complete: row.matched && complete };
  const same = receipt.frontier === mine.frontier && receipt.manifest === mine.manifest;
  return { state: same ? (complete ? 'complete' : 'verified') : 'syncing', at: receipt.at, complete: same && complete };
}

module.exports = { load, make, verify, receive, replica, announce, state, LABEL };
