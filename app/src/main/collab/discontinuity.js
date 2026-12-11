'use strict';
/*
 * Continuity for a shared vault whose members can no longer agree on a common continuation.
 *
 * Ordinary life is not this: the creator closing the laptop, a member editing offline, a link
 * dropping and coming back, and a group of members carrying on without the creator are all
 * healthy, and reconcile through the ordinary verified path (peer.js / permissionRuntime.js).
 * This module is entered only when that path has *evidence* that it cannot finish — a verified
 * authority fork, or a permission checkpoint that every connected member holding the policy has
 * affirmatively said it does not have. A socket that is merely quiet, a presence dot, a
 * timeout on its own and a creator who is simply away are none of those things.
 *
 * Three durable things live here, all private to this computer (never in the shared folder):
 *
 *   incident.json       one recovery incident: its id, why it was opened, and its candidates
 *   candidates/*.json   what each participating replica held when the break was established
 *   continuation.json   the signed record that chose a continuation, and its generation
 *
 * Selecting a continuation never deletes another candidate and never touches the folder: the
 * generation directories are content-addressed and stay where they are, so an abandoned branch
 * can still be inspected, exported or merged by hand. Nothing here grants membership or
 * administrative authority — it chooses which verified data the existing vault continues from.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const keys = require('./keys');
const { readPrivateJson, writePrivateJson, serialQueue } = require('./privateFile');
const { readRoles, readPolicy, policyId, roleHash } = require('./permissions');

const LIMIT = 32 * 1024 * 1024;
const HEX32 = /^[0-9a-f]{32}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const SIG = /^[0-9a-f]{128}$/;
const INCIDENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_CANDIDATES = 32;
const MAX_RETIRED = 16;
/** How long a member may be told "waiting for a peer" before the panel stops saying it is fine. */
const MAX_CONTINUATION = 0xffffffff;

const recoveryDir = (shared) => path.join(shared.dataDir, shared.id, 'recovery');
const incidentFile = (shared) => path.join(recoveryDir(shared), 'incident.json');
const candidateDir = (shared, incident = shared.incident?.id) => {
  if (incident && !INCIDENT.test(incident)) throw new Error('Invalid recovery incident');
  return incident ? path.join(recoveryDir(shared), incident, 'candidates') : path.join(recoveryDir(shared), 'candidates');
};
const continuationFile = (shared) => path.join(recoveryDir(shared), 'continuation.json');
const conflictFile = (shared) => path.join(recoveryDir(shared), 'continuation-conflict.json');
const candidateFile = (shared, device, incident) => path.join(candidateDir(shared, incident), `${device}.json`);

const queueFor = (shared) => (shared.recoveryQueue ||= serialQueue());

// --- the continuation record ---------------------------------------------------------------

/**
 * What a continuation record signs. The selected checkpoint manifest is inside the policy it
 * carries (`cut`), and `policyId` covers every field of that policy including the cut, so the
 * signature binds vault, incident, generation, the chosen data and the branches it retires.
 */
const recordBody = (r) => Buffer.from(JSON.stringify(['integra/recovery/v1', r.vault, r.incident, r.cont,
  roleHash(r.packet.roles), r.packet.heads.map(policyId).sort(), r.retired.slice().sort()]));

/**
 * The coordinator's signed choice: `packet` is the single verified policy head the vault
 * continues from (its cut is the selected checkpoint), `cont` is the new continuation
 * generation, `retired` names the branch heads it supersedes.
 *
 * Signed with the vault's administration key, so only the creator (and, once designated, a
 * delegated home peer holding its own grant) can publish one. Selecting data grants nothing.
 */
function makeContinuation({ shared, incident, packet, retired = [], cont = null }) {
  if (!shared.adminSecretKey) throw new Error('Only the vault’s creator can choose a continuation');
  if (!INCIDENT.test(String(incident))) throw new Error('Invalid recovery incident');
  const head = packet?.heads?.[0];
  if (!head) throw new Error('Choose one verified copy to continue from');
  const generation = cont ?? (shared.continuation || 0) + 1;
  if (!Number.isSafeInteger(generation) || generation < 1 || generation > MAX_CONTINUATION) throw new Error('Invalid continuation generation');
  const r = {
    v: 1, vault: shared.id, incident, cont: generation,
    packet: { roles: packet.roles, heads: [head] },
    retired: [...new Set(retired.map(String))].sort(), author: require('./authorityChain').headKey(shared.adminPublicKey).toString('hex'), sig: '',
  };
  r.sig = keys.sign(recordBody(r), shared.adminSecretKey).toString('hex');
  return r;
}

/**
 * Checks a record against this vault before anything is adopted. Throws with a plain reason.
 * The packet's own administrator signatures are rechecked here too: a record signed by the
 * creator cannot smuggle in a policy the creator did not sign as a policy.
 */
function verifyContinuation(raw, { shared, admit = null, historical = false }) {
  const fail = (why) => { throw new Error(`Invalid recovery record: ${why}`); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('not an object');
  const fields = ['v', 'vault', 'incident', 'cont', 'packet', 'retired', 'author', 'sig'];
  if (Object.keys(raw).length !== fields.length || !fields.every((f) => Object.hasOwn(raw, f))) fail('unexpected fields');
  if (raw.v !== 1 || !HEX32.test(String(raw.vault)) || raw.vault !== shared.id) fail('another vault');
  if (!INCIDENT.test(String(raw.incident))) fail('incident id');
  if (!Number.isSafeInteger(raw.cont) || raw.cont < 1 || raw.cont > MAX_CONTINUATION) fail('generation');
  const chainKeys = (shared.adminPublicKey.authority?.keys || [shared.adminPublicKey]).map((k) => k.toString('hex'));
  if (!chainKeys.includes(raw.author)) fail('not signed by this vault’s creator');
  if (typeof raw.sig !== 'string' || !SIG.test(raw.sig)) fail('signature');
  if (!Array.isArray(raw.retired) || raw.retired.length > MAX_RETIRED || raw.retired.some((id) => !HEX64.test(String(id)))) fail('retired branches');
  const packet = raw.packet;
  if (!packet || typeof packet !== 'object' || Array.isArray(packet) || Object.keys(packet).length !== 2
    || !Array.isArray(packet.heads) || packet.heads.length !== 1) fail('a continuation is one verified copy');
  const roles = readRoles(packet.roles, shared.id, shared.adminPublicKey);
  const head = readPolicy(packet.heads[0], roles, {
    vault: shared.id, adminPublicKey: shared.adminPublicKey, admit: historical ? null : (admit || ((d, c) => shared.admit(d, c))),
  });
  const id = policyId(head);
  if (raw.retired.includes(id)) fail('the chosen copy is also listed as retired');
  if (require('./authorityChain').verifyFor(shared.adminPublicKey, 'recovery', raw.cont, Buffer.from(raw.sig, 'hex'), recordBody(raw)) < 0) fail('signature does not verify');
  return { record: { ...raw, packet: { roles, heads: [head] } }, policy: id, cont: raw.cont, incident: raw.incident };
}

/** The generation this computer has accepted, and the record that put it there (null at 0). */
async function loadContinuation(shared) {
  const saved = await readPrivateJson(continuationFile(shared), 'shared-vault recovery record', LIMIT);
  shared.continuation = 0; shared.recoveryRecord = null; shared.retiredBranches = [];
  if (!Object.keys(saved).length) return null;
  const parsed = verifyContinuation(saved.record, { shared, historical: true });
  if (saved.cont !== parsed.cont) throw new Error('Recovery generation does not match its signed record');
  shared.continuation = parsed.cont; shared.recoveryRecord = parsed.record;
  shared.retiredBranches = Array.isArray(saved.retired) ? saved.retired : [];
  const conflict = await readPrivateJson(conflictFile(shared), 'recovery conflict', LIMIT);
  if (conflict.cont === parsed.cont) {
    const other = verifyContinuation(conflict.record, { shared, historical: true });
    if (other.cont === parsed.cont && !recordBody(other.record).equals(recordBody(parsed.record))) {
      shared.continuationConflict = 'Two different continuations were chosen for this recovery; the creator must resolve them';
      shared.permissions.ready = false; shared.permissions.busy = true;
    }
  }
  return parsed;
}

/**
 * Adopt a chosen continuation, inside the existing vault. Order matters and every step is
 * idempotent, so a crash anywhere is finished by the next open:
 *
 *   1. the selected checkpoints are present (or fetched from a member who has them)
 *   2. the retired branch is written down before it stops being current
 *   3. the record is durable BEFORE the new policy is accepted — a crash can then never leave
 *      this computer publishing on the new branch without the fence that stops the old one
 *   4. the new policy becomes current, and activation rebuilds the accepted replica
 */
async function adoptContinuation(shared, raw, { admit = null, guard = () => {} } = {}) {
  return queueFor(shared)(async () => {
    guard();
    const parsed = verifyContinuation(raw, { shared, admit });
    if (parsed.cont < (shared.continuation || 0)) throw new Error('This computer has already continued past that recovery');
    if (parsed.cont === (shared.continuation || 0)) {
      const same = shared.recoveryRecord && recordBody(shared.recoveryRecord).equals(recordBody(parsed.record));
      if (same) {
        if (shared.continuationConflict) throw new Error(shared.continuationConflict);
        if (shared.permissions.continuation === parsed.cont) return { adopted: true, already: true, cont: parsed.cont };
        // A prior install failed after its intent was saved. Finish it on this retry.
      } else {
        const problem = 'Two different continuations were chosen for this recovery; the creator must resolve them';
        await shared.authority.transition(async () => {
          shared.continuationConflict = problem;
          shared.permissions.ready = false; shared.permissions.busy = true;
          await writePrivateJson(conflictFile(shared), { cont: parsed.cont, record: parsed.record }, LIMIT);
        });
        shared.emit('permission');
        throw new Error(problem);
      }
    }
    if (shared.disabled === 'removed') throw new Error('This device was removed from the vault');
    const cut = parsed.record.packet.heads[0].cut;
    if (!shared.runtime?.fetchNamed) throw new Error('This vault is not open');
    // Every checkpoint the chosen copy names, fetched before the policy becomes current: a member
    // adopting a copy it never held has none of them, and activation refuses what it cannot read.
    await shared.authority.transition(() => {
      guard();
      shared.permissions.ready = false; shared.permissions.busy = true;
    });
    shared.emit('permission');
    await shared.bridge?.stop({ flush: false }); guard();
    await shared.runtime.work(() => {}); guard();
    await shared.runtime.fetchNamed([cut.index, ...Object.values(cut.docs)].map((ref) => ref.hash)); guard();
    const retiring = {
      at: Date.now(), cont: shared.continuation || 0, policy: shared.permissions.hash || null,
      packet: shared.permissions.packet ? shared.permissions.packet() : null,
    };
    const incidentDir = path.join(recoveryDir(shared), parsed.incident);
    await fs.mkdir(incidentDir, { recursive: true, mode: 0o700 });
    if (retiring.policy) await writePrivateJson(path.join(incidentDir, `retired-${retiring.policy}.json`), retiring, LIMIT);
    const retired = [...new Set([...(shared.retiredBranches || []), ...(retiring.policy ? [retiring.policy] : [])])];
    await shared.authority.transition(async () => {
      guard();
      verifyContinuation(raw, { shared, admit }); // membership may change while fetching the copy
      await writePrivateJson(continuationFile(shared), { cont: parsed.cont, record: parsed.record, retired }, LIMIT);
      shared.continuation = parsed.cont; shared.recoveryRecord = parsed.record; shared.retiredBranches = retired;
      await shared.permissions.install(parsed.record.packet, { cont: parsed.cont, retired: parsed.record.retired });
      shared.continuationConflict = null; shared.permissions.busy = false;
    });
    shared.emit('continuation', parsed);
    shared.emit('permission');
    // Connections are carried across the switch, not torn down. Closing them made recovery depend
    // on rediscovering every member, which is not deterministic: in-memory links never come back and
    // a real swarm may take a minute. The retired branch is refused by the policy path instead
    // (Permissions.retire), so a peer that has not adopted cannot re-admit it — and each live
    // connection simply re-negotiates the new policy on the socket it already has.
    for (const peer of shared.peers) peer.continuationMoved?.(parsed.cont);
    if (shared.runtime?.kick) shared.runtime.kick();
    return { adopted: true, cont: parsed.cont, policy: parsed.policy };
  });
}

// --- candidates ----------------------------------------------------------------------------

/** What this replica holds, as a candidate: identities and coverage, never a copy of the data. */
async function localCandidate(shared, { device = null, alias = null } = {}) {
  const digest = shared.digest();
  const docs = [...shared.docs.live()].filter(([, entry]) => entry.kind === 'text' && !entry.deleted);
  let drafts = 0;
  try {
    const names = await fs.readdir(path.join(shared.dataDir, shared.id, 'rejected-edits'));
    drafts = names.filter((n) => /\.pending\.json$/.test(n)).length;
  } catch { drafts = 0; }
  return {
    device: device || shared.device.publicKey.toString('hex'),
    alias: alias || null,
    at: Date.now(),
    policy: shared.permissions.hash || null,
    roles: shared.permissions.roles ? roleHash(shared.permissions.roles) : null,
    epoch: shared.epoch,
    cont: shared.continuation || 0,
    cut: shared.permissions.cut || null,
    notes: docs.length,
    paths: docs.map(([, entry]) => entry.path).sort(),
    drafts,
    documents: Object.keys(digest).length,
    generation: shared.permissions.hash || null,
  };
}

/** Write (or refresh) this replica's candidate under the incident. Nothing is ever removed. */
async function captureCandidate(shared, incident, { reason = null } = {}) {
  return queueFor(shared)(async () => {
    const candidate = { ...(await localCandidate(shared)), reason };
    await fs.mkdir(candidateDir(shared, incident), { recursive: true, mode: 0o700 });
    await writePrivateJson(candidateFile(shared, candidate.device, incident), candidate, LIMIT);
    const saved = await readPrivateJson(incidentFile(shared), 'recovery incident', LIMIT);
    if (saved.id === incident) await writePrivateJson(incidentFile(shared), { ...saved, captured: { ...(saved.captured || {}), [candidate.device]: Date.now() } }, LIMIT);
    return candidate;
  });
}

/** A candidate another member reported over the wire (summary only: it holds its own data). */
async function capturePeerCandidate(shared, incident, report) {
  if (!report || !HEX64.test(String(report.device))) return null;
  return queueFor(shared)(async () => {
    const candidate = {
      device: report.device, alias: report.alias || null, at: Date.now(), remote: true,
      policy: HEX64.test(String(report.policy)) ? report.policy : null,
      roles: HEX64.test(String(report.roles)) ? report.roles : null,
      epoch: Number.isSafeInteger(report.epoch) ? report.epoch : 0,
      cont: Number.isSafeInteger(report.cont) ? report.cont : 0,
      cut: report.cut && typeof report.cut === 'object' ? report.cut : null,
      notes: Number.isSafeInteger(report.notes) ? report.notes : null,
      documents: Number.isSafeInteger(report.documents) ? report.documents : null,
      paths: Array.isArray(report.paths) ? report.paths.filter((p) => typeof p === 'string').slice(0, 2000) : [],
    };
    await fs.mkdir(candidateDir(shared, incident), { recursive: true, mode: 0o700 });
    const existing = await readPrivateJson(candidateFile(shared, candidate.device, incident), 'recovery candidate', LIMIT).catch(() => ({}));
    await writePrivateJson(candidateFile(shared, candidate.device, incident), { ...candidate, firstAt: existing.firstAt || candidate.at }, LIMIT);
    const saved = await readPrivateJson(incidentFile(shared), 'recovery incident', LIMIT);
    if (saved.id === incident) await writePrivateJson(incidentFile(shared), { ...saved, captured: { ...(saved.captured || {}), [candidate.device]: Date.now() } }, LIMIT);
    return candidate;
  });
}

async function candidates(shared) {
  const names = await fs.readdir(candidateDir(shared)).catch((error) => { if (error.code === 'ENOENT') return []; throw error; });
  const out = [];
  for (const name of names.filter((n) => /^[0-9a-f]{64}\.json$/.test(n)).slice(0, MAX_CANDIDATES)) {
    const candidate = await readPrivateJson(path.join(candidateDir(shared), name), 'recovery candidate', LIMIT).catch(() => null);
    if (candidate && candidate.device) out.push(candidate);
  }
  return out.sort((a, b) => (a.at || 0) - (b.at || 0));
}

// --- the incident --------------------------------------------------------------------------

const newIncidentId = () => crypto.randomUUID();

/**
 * Open (or refresh) the recovery incident for this vault. Idempotent: while an incident is open
 * its id is kept, so every candidate, retired branch and record stays under one id even across
 * restarts, and a restart cannot quietly start a second recovery of the same break.
 */
async function openIncident(shared, { kind, reasons = [], verified = false } = {}) {
  return queueFor(shared)(async () => {
    const saved = await readPrivateJson(incidentFile(shared), 'recovery incident', LIMIT);
    if (saved.id && saved.state === 'open' && INCIDENT.test(saved.id)) {
      const next = { ...saved, kind, reasons, verified, updatedAt: Date.now() };
      await writePrivateJson(incidentFile(shared), next, LIMIT);
      shared.incident = next;
      return next;
    }
    const incident = {
      id: newIncidentId(), vault: shared.id, state: 'open', kind, reasons, verified,
      openedAt: Date.now(), updatedAt: Date.now(), cont: shared.continuation || 0, coordinator: null, captured: {},
    };
    await writePrivateJson(incidentFile(shared), incident, LIMIT);
    shared.incident = incident;
    return incident;
  });
}

async function loadIncident(shared) {
  const saved = await readPrivateJson(incidentFile(shared), 'recovery incident', LIMIT).catch(() => ({}));
  shared.incident = saved.id && INCIDENT.test(saved.id) ? saved : null;
  return shared.incident;
}

async function resolveIncident(shared, { by = null } = {}) {
  return queueFor(shared)(async () => {
    const saved = await readPrivateJson(incidentFile(shared), 'recovery incident', LIMIT);
    if (!saved.id) return null;
    const next = { ...saved, state: 'resolved', resolvedAt: Date.now(), resolvedBy: by };
    await writePrivateJson(incidentFile(shared), next, LIMIT);
    shared.incident = next;
    return next;
  });
}

// --- is this actually a discontinuity? -----------------------------------------------------

/**
 * Classify this replica's continuity. Only `verified: true` may gate content or open an
 * incident; everything else keeps its ordinary behaviour, including "the creator is away".
 *
 * Kinds:
 *   removed          this device was removed — a different, already-decided state
 *   ok               verified permissions are active; ordinary sync is running
 *   conflict         two verified authority/permission branches: an authority fork
 *   missing-baseline the checkpoint our policy needs is not held by any member online, and one
 *                    of them has said so explicitly
 *   waiting          nothing is wrong yet: no member connected, or repair still in progress
 */
function diagnose(shared) {
  if (shared.disabled === 'removed') return { kind: 'removed', verified: false, reasons: ['This device was removed from the vault'] };
  const reasons = [];
  if (shared.continuationConflict) reasons.push(shared.continuationConflict);
  if (shared.authorityConflict?.length) reasons.push('Conflicting signed vault-key changes are held on this computer');
  if (shared.permissions?.conflicted) reasons.push('Two concurrent administrator permission changes are held on this computer');
  if (reasons.length) return { kind: 'conflict', verified: true, reasons };
  if (shared.permissions?.ready && !shared.permissions.busy) return { kind: 'ok', verified: false, reasons: [] };

  const peers = [...(shared.peers || [])].filter(p => !p.closed && (p.authed || p.continuationPending));
  const reports = peers.map(p => shared.reunionReports?.get(p.device));
  const mine = shared.permissions?.hash;
  const refs = shared.permissions?.cut ? [shared.permissions.cut.index, ...Object.values(shared.permissions.cut.docs)].map(r => r.hash) : [];
  const lacking = refs.filter(hash => shared.runtime?.awaiting?.(hash) && peers.length
    && reports.every(r => r?.policy === mine && Array.isArray(r.lacks) && r.lacks.includes(hash)));
  if (mine && refs.length && peers.length && lacking.length) {
    return {
      kind: 'missing-baseline', verified: true,
      reasons: [`No member online holds the checkpoint this vault continues from (${lacking.length} of ${refs.length} missing)`],
      missing: lacking,
    };
  }
  if (!reports.length) return { kind: 'waiting', verified: false, reasons: ['No member is connected yet'] };
  return { kind: 'waiting', verified: false, reasons: ['Catching up with the members that are online'] };
}

module.exports = {
  recoveryDir, incidentFile, continuationFile, candidateDir,
  makeContinuation, verifyContinuation, loadContinuation, adoptContinuation,
  localCandidate, captureCandidate, capturePeerCandidate, candidates,
  openIncident, loadIncident, resolveIncident, diagnose, newIncidentId,
  INCIDENT, MAX_RETIRED,
};
