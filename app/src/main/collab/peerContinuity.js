'use strict';
// Authentication and recovery of a live peer connection. Methods run with the Peer as receiver.
const { proofMatches } = require('./keys');
const { MAX_RECORD, rotationId } = require('./members');
const { MAX_FRAME } = require('./wire');
const CONTINUATION_MS = 20 * 1000;

function auth(header) {
  if (this.awaitingRotate) throw new Error('Spoke twice before proving the vault key');
  // Protocol 4 carries private messages, folder access and the Everyone scope; older builds are refused before any vault data is sent (plan 03 §5.4).
  if (header.v !== 4) { this.upgradeNeeded = true; throw new Error('Update Integra on every member device to use private messages and folder access'); }
  this.groupHomesVersion = header.groupHomes === 1 ? 1 : 0;
  if (require('./groups').readGroups(this.shared.docs.index).some(g => g.home) && this.groupHomesVersion !== 1) throw new Error('Update Integra to use group homes');
  this.workflowVersion = header.workflows === 1 ? 1 : 0;
  if (this.shared.workflows?.checkpoint && this.workflowVersion !== 1) throw new Error('Update Integra to use upgraded shared workflows');
  // Shared course content is a newer record; a client that cannot read it would set it aside.
  this.curriculaVersion = header.curricula === 1 ? 1 : 0;
  this.courseFormat = Number.isSafeInteger(header.courseFormat) && header.courseFormat >= 4 ? header.courseFormat : 3;
  if (this.shared.workflows?.contents?.size && this.curriculaVersion !== 1) throw new Error('Update Integra to use shared curricula');
  this.chatVoiceVersion = header.chatVoice === 1 ? 1 : 0;
  if (this.chatVoiceVersion !== 1 && require('./voice').hasVoice(this.shared.docs.index)) throw new Error('Update Integra to receive voice notes');
  this.serviceVersion=header.services===1?1:0;this.serviceCredential=header.cred;
  require('./vaultAi').wire(this.shared);
  this.claimsVersion = header.claims === 1 ? 1 : 0;
  if (this.claimsVersion !== 1 && this.shared.docs.index.share.has('claims') && this.shared.docs.index.getMap('claims').size) throw new Error('Update Integra to join groups by invite code');
  this.recoveryCopiesVersion = header.recoveryCopies === 1 ? 1 : 0;
  this.libraryVersion = header.library === 1 ? 1 : 0;
  // A vault that delegates invitations has a record only a client that reads it can verify.
  this.grantsVersion = header.grants === 1 && header.authority === 1 ? 1 : 0;
  if ((this.shared.grantSet || this.shared.adminPublicKey?.authority?.links.length) && this.grantsVersion !== 1) throw new Error('Update Integra to use delegated invitations');
  const admitted = this.shared.admit(this.remoteKey, header.cred);
  if (!admitted) { this.emit('refused', 'not admitted'); throw new Error('This device was not invited to the vault'); }
  // With invitations cut, a device this computer does not already know is not let in; members it knows stay.
  if (this.shared.permissions.invitesOff && !admitted.creator && !this.shared.roster.known.has(this.device)) { this.emit('refused', 'invitations are cut'); throw new Error('Invitations are turned off for this vault'); }
  // A code a member made (not the creator's, nor a creator-granted invite grant) admits a new device only when an administrator
  // made it or the vault lets every member invite. Devices this computer already knows (a member rejoining) are not asked.
  if (admitted.via && !admitted.grant && !this.shared.permissions.memberInvites && !this.shared.permissions.isAdmin(admitted.via) && !this.shared.roster.known.has(this.device)) { this.emit('refused', 'members cannot invite'); throw new Error('Only the creator or an administrator can invite people to this vault'); }
  // A retired authority admits no new device: its tickets, and its own admission, only keep seats that already exist (authorityChain.js).
  if (admitted.retired && !this.shared.roster.known.has(this.device)) { this.emit('refused', 'retired authority'); throw new Error('That invitation was issued by an authority this vault has handed on'); }
  this.admission = admitted;
  if (admitted.revoked) {
    // Removed, or joining on a withdrawn link: told so with the creator's signed change, then dropped.
    const payload = this.shared.rotationFor();
    if (payload) this.sendRotation(payload);
    setTimeout(() => this.close('this device was removed from the vault'), 500);
    return;
  }
  const proof = Buffer.from(typeof header.proof === 'string' ? header.proof : '', 'hex');
  const epoch = header.epoch;
  if (!Number.isInteger(epoch) || epoch < 0) throw new Error('Bad key epoch');
  if (epoch > this.shared.epoch) {
    // An admitted member on a newer key: they will send the signed change, or this ends.
    this.awaitingRotate = true;
    this.reader.limit = MAX_RECORD + 1024;
    this.rotateTimer = setTimeout(() => this.close('the other member is on a newer key'), 8000);
    return;
  }
  const key = this.shared.keyFor?.(epoch) ?? (epoch === this.shared.epoch ? this.shared.key : null);
  const mismatch = !key || !proofMatches(key, this.handshakeHash, this.remoteKey, proof);
  if (epoch <= this.shared.epoch && this.shared.rotation?.record.epoch === this.shared.epoch
    && (mismatch || (epoch === this.shared.epoch && header.rotation && header.rotation !== rotationId(this.shared.rotation)))) {
    // Signed records are safe to exchange before proof; no handoff is granted.
    // This makes equal-epoch forks discoverable instead of an unexplained refusal.
    this.sendRotation(this.shared.rotationFor());
    this.awaitingRotate = true; this.reader.limit = MAX_RECORD + 1024;
    this.rotateTimer = setTimeout(() => this.close('conflicting vault keys'), 8000);
    return;
  }
  if (mismatch) {
    this.emit('refused', epoch);
    throw new Error('This member does not hold the current vault key');
  }
  if (epoch < this.shared.epoch) {
    // A member still on an old key: hand on the change, with their box — the creator's, or, for
    // an admitted member the creator's record missed, this computer's (shared.rotationFor).
    const payload = this.shared.rotationFor({ device: this.remoteKey, ticket: admitted.ticket });
    if (payload) this.sendRotation(payload);
    setTimeout(() => this.close('moved to the new key'), 500);
    return;
  }
  if (header.paths !== 2) { this.upgradeNeeded = true; throw new Error('Update Integra on every member device to use portable shared filenames'); }
  if (this.shared.canAuthenticate?.(this) === false) throw new Error('The vault has reached its connection limit');
  // Continuity: a vault that has been through a recovery has a continuation generation, and a
  // member on a retired one may not publish into it. This is enforced here, before any content
  // frame is accepted, not by a flag the window could ignore.
  const theirs = Number.isSafeInteger(header.cont) && header.cont >= 0 ? header.cont : 0;
  const mine = this.shared.continuation || 0;
  if (theirs > mine) {
    // This computer is behind a continuation. It accepts nothing until the record verifies.
    // Their proof is kept: after adopting, this side authenticates against it rather than
    // needing a second connection to be discovered.
    this.heldAuth = header;
    this.continuationPending = true;
    // Checkpoints travel in megabyte frames, and this member is fetching one.
    this.reader.limit = MAX_FRAME;
    holdConnection.call(this, 'the vault continued without this member');
    this.wantRecovery();
    this.emit('continuity');
    return;
  }
  this.cont = theirs;
  this.awaitingContinuation = false; this.continuationPending = false;
  clearTimeout(this.continuationTimer); this.continuationTimer = null;
  if (theirs < mine) {
    // A member still on the branch this vault retired. It is authenticated — it has proved the
    // vault key and it is a member — so it can read the checkpoints it needs in order to adopt
    // the choice. What it may not do is publish: `#apply` refuses a write from a connection
    // proved against a retired generation, and the policy is withheld until it adopts.
    this.cont = theirs;
    this.awaitingContinuation = true;
    holdConnection.call(this, 'this member did not adopt the continuation');
    const payload = this.shared.recoveryPayload();
    if (payload) this.sendRecovery(payload);
    this.emit('continuity');
  }
  this.authed = true;
  clearTimeout(this.authTimer);
  this.reader.limit = MAX_FRAME;
  this.shared.remember(this.remoteKey, header.cred);
  this.emit('authed');
  this.sendReunion();
  if (!this.awaitingContinuation) this.sendPolicy();
}

/**
 * This vault continued, on a connection that was proved against the branch it retired. Nothing
 * is closed: the generation is updated, the policy negotiation is restarted on the same socket,
 * and content resumes once both sides announce the new policy. Deterministic by construction —
 * it depends on no new connection being discovered.
 */
function continuationMoved(cont) {
  if (this.closed) return;
  // This changes our generation, not the remote's. Content stays fenced until its
  // authenticated reunion confirms adoption. A held AUTH still needs to be rechecked.
  this.policy.remote = null; this.policy.sent = null; this.policy.started = null;
  this.pending.clear();
  clearTimeout(this.batchTimer); this.batchTimer = null;
  this.states.policyChanged();
  if (this.authed) {
    this.awaitingContinuation = true;
    holdConnection.call(this, 'this member did not adopt the continuation');
    this.sendRecovery(this.shared.recoveryPayload());
  }
  this.sendReunion();
}

/** A member held on a retired continuation has adopted the one this vault is on. */
function continuationAdopted() {
  if (!this.awaitingContinuation) return false;
  this.awaitingContinuation = false;
  this.cont = this.shared.continuation || 0;
  clearTimeout(this.continuationTimer); this.continuationTimer = null;
  // An earlier announcement may have been discarded while the remote was held.
  // Force a fresh exchange after both ends acknowledge the new generation.
  this.policy.sent = null; this.policy.started = null;
  this.sendReunion();
  this.sendPolicy();
  return true;
}

/** Wait for a continuation record without holding the pre-auth frame limit open forever. */
function holdConnection(reason) {
  clearTimeout(this.authTimer);
  clearTimeout(this.continuationTimer);
  this.continuationTimer = setTimeout(() => this.close(reason), CONTINUATION_MS);
  this.continuationTimer.unref?.();
}

function sendReunion(wantRecord, send) {
  if (this.closed) return;
  try { send('REUNION', { ...this.shared.reunion(), wantRecord: wantRecord === true }); } catch { /* closing */ }
}

/** This computer is behind: ask the member ahead of it for the record that put it there. */
function wantRecovery() { this.sendReunion(true); }

function sendRecovery(payload, send) { if (!this.closed && payload) send('RECOVERY', {}, payload); }

/**
 * A continuation record arrived. If it verifies and moves this computer forward, the
 * connection carries on from the new generation instead of being torn down and rediscovered.
 */
async function adoptRecord(payload, sendAuth) {
  const before = this.shared.continuation || 0;
  let result = null;
  try { result = await this.shared.onRecoveryRecord(payload); }
  catch (error) { this.shared.emit('problem', error); return null; }
  if (!result?.adopted || (this.shared.continuation || 0) <= before) return result;
  clearTimeout(this.continuationTimer); this.continuationTimer = null;
  if (!this.authed) {
    // Both directions of a connection prove themselves separately, and both were proved
    // against the branch just retired. This side speaks again on the new generation, and the
    // proof the member ahead of us sent is used as it stands — it is already on that
    // generation, so waiting for it to repeat itself would hold the connection open for nothing.
    const held = this.heldAuth; this.heldAuth = null;
    sendAuth();
    if (held) auth.call(this, held);
  }
  // Said whether this side just authenticated or already was: the member that handed over the
  // record holds this connection back until it hears that the choice was taken. Returning early
  // after authenticating left it holding, and the link dead for content.
  this.sendReunion();
  return result;
}


module.exports = { auth, continuationMoved, continuationAdopted, holdConnection, sendReunion, wantRecovery, sendRecovery, adoptRecord };
