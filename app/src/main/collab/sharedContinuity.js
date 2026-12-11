'use strict';
const { roleHash } = require('./permissions');
const recovery = require('./discontinuity');
// --- continuity (discontinuity.js) --------------------------------------------------------------

/** What this replica holds, sent to every member it connects to. Bounded and non-secret. */
function reunion() {
  const p = this.permissions;
  const texts = [...this.docs.live()].filter(([, entry]) => entry.kind === 'text' && !entry.deleted);
  return {
    v: 1,
    policy: p?.hash || null,
    roles: p?.roles ? roleHash(p.roles) : null,
    epoch: this.epoch,
    cont: this.continuation || 0,
    cut: p?.cut || null,
    notes: texts.length,
    documents: Object.keys(this.digest()).length,
    lacks: [...(this.runtime?.waiters?.keys() || [])].slice(0, 64),
  };
}

/**
 * A member's account of itself. It is a claim, not a fact: it can establish that two members
 * hold *different* verified branches (both sides signed what they hold), never that one of
 * them is wrong. Nothing here is trusted for content or authority.
 */
function onReunion(header, peer) {
  if (!header || typeof header !== 'object' || Array.isArray(header) || header.v !== 1) return null;
  const report = {
    device: peer.device,
    policy: typeof header.policy === 'string' && /^[0-9a-f]{64}$/.test(header.policy) ? header.policy : null,
    roles: typeof header.roles === 'string' && /^[0-9a-f]{64}$/.test(header.roles) ? header.roles : null,
    epoch: Number.isSafeInteger(header.epoch) ? header.epoch : 0,
    cont: Number.isSafeInteger(header.cont) ? header.cont : 0,
    cut: header.cut && typeof header.cut === 'object' ? header.cut : null,
    notes: Number.isSafeInteger(header.notes) ? header.notes : null,
    documents: Number.isSafeInteger(header.documents) ? header.documents : null,
    lacks: Array.isArray(header.lacks) ? header.lacks.filter((h) => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h)).slice(0, 64) : [],
    at: Date.now(),
  };
  this.reunionReports.set(peer.device, report);
  // Asked for the record: give it. Without this a member carried across a continuation in place
  // asks the member that continued for the record and waits for an answer nothing sent — the
  // two sides then hold different policies on a live socket and content stops.
  if (header.wantRecord === true && (this.continuation || 0) > report.cont) {
    const payload = this.recoveryPayload();
    if (payload) peer.sendRecovery?.(payload);
    return report;
  }
  // A member further along a continuation: ask for the record that put it there.
  if (report.cont > (this.continuation || 0)) peer.wantRecovery?.();
  // A member this connection was holding back now reports the continuation this vault is on,
  // and the same policy: it adopted the choice, so the connection stops being held.
  else if (report.cont === (this.continuation || 0) && report.cont > 0
    && report.policy && report.policy === this.permissions?.hash) peer.continuationAdopted?.();
  if (this.adminSecretKey && this.incident?.state === 'open' && report.policy === this.permissions?.hash
    && ![...(this.recoveryCopies?.values() || [])].some(r => r.device === peer.device && r.incident === this.incident.id)) peer.requestCopy?.(this.incident.id);
  this.emit('continuity');
  return report;
}

/** A member a member said it does not hold this checkpoint: evidence, not a verdict. */
function noteBaseMissing(hash, peer) {
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return;
  if (this.baseMissing.size >= 4096) this.baseMissing.delete(this.baseMissing.values().next().value);
  this.baseMissing.add(hash);
  if (peer && !peer.closed && (peer.authed || peer.continuationPending)) {
    const report = this.reunionReports.get(peer.device);
    if (report) report.lacks = [...new Set([...(report.lacks || []), hash])].slice(0, 64);
  }
  this.emit('continuity');
}

/** A coordinator's signed continuation. Adopted only if it verifies for this vault. */
async function onRecoveryRecord(payload) {
  let raw;
  try { raw = JSON.parse(Buffer.from(payload).toString('utf8')); } catch { return null; }
  if (!raw || raw.vault !== this.id) return null;
  if (!Number.isSafeInteger(raw.cont) || raw.cont < (this.continuation || 0)) return null;
  return recovery.adoptContinuation(this, raw).catch((error) => { this.emit('problem', error); return null; });
}

/** The signed choice this computer holds, to hand to a member on an older continuation. */
function recoveryPayload() { return this.recoveryRecord ? Buffer.from(JSON.stringify(this.recoveryRecord)) : null; }

/** Adopt a continuation chosen by the coordinator (service.recoveryAdopt). */
function adoptContinuation(record) { return recovery.adoptContinuation(this, record); }

/** This replica's continuity state (see discontinuity.diagnose). */
function continuity() { return recovery.diagnose(this); }


module.exports = { reunion, onReunion, noteBaseMissing, onRecoveryRecord, recoveryPayload, adoptContinuation, continuity };
