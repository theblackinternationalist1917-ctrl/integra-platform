'use strict';
/*
 * Every shared vault on this computer, kept in sync while Integra runs — whichever vault the
 * window has open, and with the window closed until Quit. This is the one object the rest
 * of the app talks to: create, join, invite, leave, rename yourself, and the editor and
 * assistant hooks.
 *
 * A shared folder carries `.integra/shared.json` (its id, name and creator key — no
 * secret) so it is recognised wherever it is opened; the keys stay in secrets.js and the
 * list of folders in registry.js.
 */
const EventEmitter = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const keys = require('./keys');
const { createSecretStore } = require('./secrets');
const { createRegistry } = require('./registry');
const { SharedVault } = require('./shared');
const setAside = require('./setAside');
const { createSwarm } = require('./serviceSwarm');
const { removeMember } = require('./removal');
const { runVault, drain, dispose, realFolder } = require('./serviceLifecycle');
const { moveOn, finishPending, finalize } = require('./rotationService');
const { pictureBytes } = require('./faces');
const { archive, plansOf } = require('./leaveArchive');
const { handoff, keepers } = require('./handoff');
const recoveryService = require('./serviceRecovery');
const { newTicket, ticketValid, admitWithTicket, admitByAdmin, bindCredential, checkCredential, memberInviteCode, admitFromDelegatedInvite } = require('./admission');
const delegation = require('./delegation');
const { ServicePermissions, setAdmin, setReadOnly, setLocked, setMemberPins, setInvites, setMemberInvites, permissionStatus } = require('./servicePermissions');

const COLORS = 8;
const MARKER = path.join('.integra', 'shared.json');
const REMOVED_NOTICE = 'You were removed from this vault, or the invite code you joined with was withdrawn. The notes you have stay in this folder.';
const STALE_NOTICE = 'This vault changed its key and this computer does not have the new one yet. If you were already a member, it catches up by itself as soon as another member is online — or choose Resync now. If you have just joined with a code made before the change, ask for a new invite code.';
const STALE_LOOKING = 'Looking for a member to catch up from — this computer catches up as soon as one is online.';

// Native secure storage may be temporarily unavailable at startup.
const KEY_STORE_TRIES = 3;
const KEY_STORE_WAIT_MS = 200;
const keyStoreUnready = (error) => /is temporarily unavailable|Secure credential storage is unavailable/i.test(String(error?.message || error));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class CollabService extends EventEmitter {
  constructor({ dataDir, protection, trash, network = {}, sweepMs }) {
    super();
    Object.assign(this, { dataDir, trash, network, sweepMs });
    this.secrets = createSecretStore(path.join(dataDir, 'secrets.json'), protection);
    this.registry = createRegistry(path.join(dataDir, 'vaults.json'));
    this.open = new Map(); // vaultId -> { shared, swarm, device }
    this.paused = new Map(); // vaultId -> reason
    this.notices = new Map(); // vaultId -> something the person should know (removed, stale key)
    this.permissionAuthority = new ServicePermissions(this);
    this.contentLocked = false; // the app is locked: scoped vaults serve sealed (serviceLock.js)
  }

  /** Bring up every registered vault. One that cannot start is paused with its reason. */
  async start() {
    const { vaults } = await this.registry.read();
    this.permissionAuthority.load(vaults); // known scopes deny writes before network startup awaits
    for (const id of Object.keys(vaults)) {
      await this.resume(id).catch((error) => this.#pause(id, error.message));
    }
    return this;
  }

  /**
   * `#bringUp`, with the second chance the key store's own message asks for. Nothing is written
   * before the read that fails — secrets.js throws before it stores anything — so repeating the
   * bring-up cannot damage a key, and a vault that is paused for another reason is not retried.
   */
  async #bringUpWhenKeyStoreReady(id) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.#bringUp(id);
      } catch (error) {
        if (attempt >= KEY_STORE_TRIES || !keyStoreUnready(error)) throw error;
        await wait(KEY_STORE_WAIT_MS * attempt);
      }
    }
  }

  #pause(id, reason) {
    this.paused.set(id, reason);
    this.emit('changed', id);
  }

  /** Try a paused vault again after the person unlocks or approves access to the key store. */
  resume(id) { return runVault(this, id, () => this.#resume(id), 'resume'); }
  async #resume(id) {
    if (!this.open.has(id)) {
      try { await this.#bringUpWhenKeyStoreReady(id); }
      catch (error) { this.#pause(id, error.message); throw error; }
    }
    return this.status(id);
  }

  async #bringUp(id) {
    const { vaults, alias, face } = await this.registry.read();
    const entry = vaults[id];
    this.permissionAuthority.remember(id, entry);
    const problem = await this.registry.problem(entry);
    if (problem) throw new Error(problem);
    let secret = await this.secrets.vault(id);
    if (!secret) throw new Error('This computer no longer has the key for this vault');
    const device = keys.deviceFor(await this.secrets.device(), id);
    if (!secret.cred) {
      // Shared before admission existed. The creator can admit itself; anyone else needs a new invite.
      if (!secret.adminSecretKey) throw new Error('This shared vault was joined with an earlier Integra — ask its creator for a new invite code');
      await this.secrets.setVault(id, { ...secret, cred: admitByAdmin(id, secret.adminSecretKey, device.publicKey) });
      secret = await this.secrets.vault(id);
    }
    if (secret.cred.t && !secret.cred.d) {
      const cred = bindCredential(id, secret.cred, device);
      if (!checkCredential(cred, { vaultId: id, adminPublicKey: Buffer.from(entry.adminPublicKey, 'hex'), device: device.publicKey })) throw new Error('Invalid saved device admission');
      await this.secrets.setVault(id, { ...secret, cred });
      secret = await this.secrets.vault(id);
    }
    if (!(await delegation.savedAdmissible(this, id, Buffer.from(entry.adminPublicKey, 'hex'), secret, device))) throw new Error('Invalid saved device admission');
    const shared = new SharedVault({
      id, root: entry.root, dataDir: this.dataDir, key: secret.key, epoch: secret.epoch, previous: secret.previous || [],
      adminPublicKey: Buffer.from(entry.adminPublicKey, 'hex'), adminSecretKey: secret.adminSecretKey, secrets: this.secrets,
      device, credential: secret.cred, trash: this.trash, sweepMs: this.sweepMs,
    });
    shared.contentLocked = this.contentLocked;
    let swarm;
    try {
      await shared.open();
      if (shared.disabled === 'removed') this.notices.set(id, REMOVED_NOTICE);
      shared.on('superseded', (e) => this.emit('superseded', { ...e, root: entry.root }));
      shared.on('peers', () => this.emit('changed', id));
      shared.on('continuity', () => this.emit('changed', id));
      shared.on('permission', () => this.emit('changed', id));
      shared.on('problem', (error) => { this.emit('problem', id, error); this.emit('changed', id); });
      shared.on('rotated', (change) => runVault(this, id, () => this.open.get(id)?.shared === shared ? this.#moveOn(id, change) : undefined).catch((error) => this.emit('problem', id, error)));
      shared.on('removed', () => { this.notices.set(id, REMOVED_NOTICE); this.emit('changed', id); });
      shared.on('stale', () => { this.notices.set(id, STALE_NOTICE); this.emit('changed', id); });
      shared.announce(alias || 'Someone', keys.colorIndex(device.publicKey, COLORS));
      shared.showFace(face);
      require('./serviceClaims').watch(this, id, shared, entry.claim); // a group code: keep asking until the groups have this person
      swarm = await createSwarm(this, id, shared, device, secret);
      this.open.set(id, { shared, swarm, device, isAdmin: Boolean(secret.adminSecretKey) });
      this.paused.delete(id);
      await finishPending(this, id);
      this.emit('changed', id);
      return shared;
    } catch (error) {
      if (this.open.get(id)?.shared === shared) this.open.delete(id);
      await Promise.allSettled([swarm?.destroy(), shared.close()]);
      throw error;
    }
  }


  /**
   * Bring a vault back in step, for a member who has not been removed: a paused vault is started
   * again, and a running one drops every connection and looks the members up afresh, so each
   * reconnection compares every note again and hands on any key change this computer missed
   * (shared.rotationFor). Nothing on disk is touched. A removed member is told so, not resynced.
   */
  resync(id) { return runVault(this, id, () => this.#resync(id), 'resync'); }
  async #resync(id) {
    if (this.closing) throw new Error('Integra is quitting');
    const live = this.open.get(id);
    if (!live) return this.#resume(id);
    if (live.shared.disabled === 'removed') throw new Error(REMOVED_NOTICE);
    if (live.shared.authorityConflict && live.isAdmin) await require('./removal').repairConflict(this, id);
    await finishPending(this, id);
    const secret = await this.secrets.vault(id);
    if (!secret) throw new Error('This computer no longer has the key for this vault');
    const old = live.swarm;
    // Retire the old identity's sockets before discovering replacements. Otherwise
    // cleanup can close newly connected peers and two DHTs compete for one identity.
    for (const peer of [...live.shared.peers]) peer.close('resynchronising');
    await old.destroy();
    live.swarm = await createSwarm(this, id, live.shared, live.device, secret);
    if (this.notices.get(id) === STALE_NOTICE) this.notices.set(id, STALE_LOOKING);
    this.emit('changed', id);
    return this.status(id);
  }

  // --- making and joining ---------------------------------------------------------------------

  /** Share a folder (new, or with notes already in it). Returns the vault id and its invite. */
  createShared(options) { return runVault(this, 'registration', () => this.#createShared(options)); }
  async #createShared({ root, name, alias, kind }) {
    const real = await realFolder(root);
    if (await this.forRoot(real)) throw new Error('This folder is already shared');
    if (this.permission(real, '', { tree: true }).shared) throw new Error('Choose a folder outside existing shared vaults');
    const admin = keys.newSigningPair();
    const id = keys.vaultIdFor(admin.publicKey);
    return runVault(this, id, async () => {
      this.permissionAuthority.remember(id, { root: real });
      const vaultName = keys.cleanName(name, 60) || path.basename(real);
      const device = keys.deviceFor(await this.secrets.device(), id);
      const cred = admitByAdmin(id, admin.secretKey, device.publicKey);
      await this.secrets.setVault(id, { key: keys.newVaultKey(), epoch: 0, adminSecretKey: admin.secretKey, cred });
      await writeMarker(real, { id, name: vaultName, adminPublicKey: admin.publicKey.toString('hex') });
      await this.registry.add(id, { root: real, name: vaultName, adminPublicKey: admin.publicKey.toString('hex'), kind });
      if (alias) await this.registry.setAlias(keys.cleanAlias(alias));
      await this.#bringUp(id);
      return { id, invite: kind === 'direct' ? null : await this.#invite(id) };
    });
  }

  /** Join from an invite into an empty folder; the notes arrive as members come online. */
  join(options) { return runVault(this, 'registration', () => this.#join(options)); }
  async #join({ invite, root, alias, kind }) {
    const decoded = keys.decodeInvite(invite);
    // A delegated code is signed by a member device; its grant is checked once the creator-signed set arrives (delegation.js).
    if (!decoded.delegated && !ticketValid(decoded.vaultId, decoded.adminPublicKey, decoded.ticket.seed, decoded.ticket.sig)) {
      throw new Error('That invite was not made by the vault’s creator');
    }
    return runVault(this, decoded.vaultId, async () => {
      const { vaults } = await this.registry.read();
      if (vaults[decoded.vaultId]) throw new Error(`You are already in “${vaults[decoded.vaultId].name}” (${vaults[decoded.vaultId].root})`);
      const real = await realFolder(root);
      if (this.permission(real, '', { tree: true }).shared) throw new Error('Choose a folder outside existing shared vaults');
      const visible = (await fs.readdir(real)).filter((n) => !n.startsWith('.'));
      if (visible.length) throw new Error('Join into a new, empty folder');
      const device = keys.deviceFor(await this.secrets.device(), decoded.vaultId);
      this.permissionAuthority.remember(decoded.vaultId, { root: real });
      const cred = decoded.delegated ? admitFromDelegatedInvite(decoded, device) : admitWithTicket(decoded.vaultId, decoded.ticket, device);
      await this.secrets.setVault(decoded.vaultId, { key: decoded.key, epoch: decoded.epoch, cred });
      await writeMarker(real, { id: decoded.vaultId, name: decoded.name, adminPublicKey: decoded.adminPublicKey.toString('hex') });
      await this.registry.add(decoded.vaultId, { root: real, name: decoded.name, adminPublicKey: decoded.adminPublicKey.toString('hex'), kind: decoded.direct ? 'direct' : kind, claim: require('./inviteClaims').claimOf(decoded)?.saved });
      if (alias) await this.registry.setAlias(keys.cleanAlias(alias));
      await this.#bringUp(decoded.vaultId);
      return { id: decoded.vaultId, name: decoded.name, direct: Boolean(decoded.direct) };
    });
  }

  /**
   * A new invite link, made on the creator's Mac only: each carries its own ticket, so it is one
   * person's admission, and removing that person revokes everything that joined with it.
   */
  invite(id, purpose = null) { return runVault(this, id, () => this.#invite(id, purpose)); }
  async #invite(id, purpose) {
    await finishPending(this, id);
    const live = this.open.get(id);
    const secret = await this.secrets.vault(id);
    const { vaults } = await this.registry.read();
    if (!live || !secret) throw new Error('This vault is not running on this computer');
    if (live.shared.permissions.invitesOff) throw new Error('Invitations are turned off for this vault');
    if (!purpose?.direct && !live.shared.permissions.isAdmin() && !live.shared.permissions.memberInvites) throw new Error('Only the creator or an administrator can invite people to this vault');
    const adminPublicKey = live.shared.adminPublicKey;
    if (vaults[id].kind === 'direct' && !purpose?.direct) throw new Error('A direct space is for two people');
    if (purpose) return delegation.purposeCode(this, id, secret, vaults[id].name, adminPublicKey, purpose);
    // After a handover the creator's own codes are member-signed too: a joiner holds only the first key, and cannot read the new one.
    if (secret.adminSecretKey && !live.shared.adminPublicKey.authority?.links.length) {
      const ticket = newTicket(id, secret.adminSecretKey);
      return keys.encodeInvite({ key: secret.key, epoch: secret.epoch, adminPublicKey, ticket, name: vaults[id].name });
    }
    return delegation.memberCode(this, id, secret, vaults[id].name, adminPublicKey); // any member may invite by default
  }

  /** Stop syncing a vault on this computer. The folder and its notes stay; the key goes; its data is kept (leaveArchive.js). */
  leave(id) { return runVault(this, id, () => this.#leave(id)); }
  async #leave(id) {
    const live = this.open.get(id);
    this.open.delete(id);
    const plans = plansOf(live);
    if (live) await dispose(live);
    const { vaults } = await this.registry.read();
    const kept = await archive(this.dataDir, id, vaults[id]?.name, plans);
    if (vaults[id]) await fs.rm(path.join(vaults[id].root, MARKER), { force: true }).catch(() => {});
    await this.secrets.deleteVault(id);
    await this.registry.remove(id);
    this.paused.delete(id);
    this.permissionAuthority.forget(id);
    this.emit('changed', id);
    return kept;
  }

  /** A last exchange with the vault's creator and administrators (handoff.js): how many were reached. */
  handoff(id, options) { const live = this.open.get(id); return live ? handoff(live.shared, options) : Promise.resolve({ reached: 0 }); }
  /** The same, for every vault running here at once (quitting). */
  handoffAll(options) { return Promise.allSettled([...this.open.values()].map((live) => handoff(live.shared, options))); }
  /** How many of them are connected now. */
  keepersOnline(id) { const live = this.open.get(id); return live ? keepers(live.shared).length : 0; }

  /** Save a new key (keeping the old for stragglers), switch to it, and look on its topic. */
  async #moveOn(id, change) {
    await finishPending(this, id);
    await moveOn(this, id, change);
    await finalize(this, id, change.parsed);
  }

  /** The devices removing this one would remove: every one that joined on the same invite. */
  sameInvite(id, device) {
    const live = this.open.get(id);
    const target = live?.shared.roster.entry(device);
    if (!target) return [];
    return live.shared.members().filter((m) => m.device === device || (target.ticket && m.invite === target.ticket));
  }

  /** Remove a person (the creator's device only): removal.js. */
  remove(id, device) { return removeMember(this, id, device); }

  async setAlias(alias) {
    const clean = keys.cleanAlias(alias);
    await this.registry.setAlias(clean);
    for (const { shared, device } of this.open.values()) shared.announce(clean, keys.colorIndex(device.publicKey, COLORS));
    return clean;
  }

  /** Your picture (faces.js; '' for none): kept for every shared vault, and shown in each one running now. */
  async setFace(face) {
    if (face !== '' && !pictureBytes(face)) throw new Error('Choose a PNG, JPEG or WebP picture under 16 KB');
    await this.registry.setFace(face);
    for (const { shared } of this.open.values()) shared.showFace(face);
    return face;
  }

  // --- looking things up ------------------------------------------------------------------------

  /** The vault id for a folder, if it is a shared vault on this computer. */
  async forRoot(root) {
    if (!root) return null;
    const real = await fs.realpath(root).catch(() => root);
    const { vaults } = await this.registry.read();
    return Object.entries(vaults).find(([, v]) => v.root === real)?.[0] || null;
  }

  recoveryArchive(id) { return recoveryService.archive(this, id); }
  recoveryInspect(id, policy) { return recoveryService.inspect(this, id, policy); }
  recoveryState(id) { return recoveryService.state(this, id); }
  recoveryCapture(id) { return runVault(this, id, () => recoveryService.capture(this, id)); }
  recoveryChoose(id, request) { return runVault(this, id, () => recoveryService.choose(this, id, request)); }
  live(id) { return this.open.get(id)?.shared || null; }
  setContentLocked(on) { return require('./serviceLock').setContentLocked(this, on); }
  permission(root, relPath, options = {}) { return this.permissionAuthority.permission(root, relPath, options); }
  setAdmin(id, device, on) { return runVault(this, id, async () => { await finishPending(this, id); return setAdmin(this, id, device, on); }); }
  setReadOnly(id, name, on) { return runVault(this, id, async () => { await finishPending(this, id); return setReadOnly(this, id, name, on); }); }
  setLocked(id, on) { return runVault(this, id, async () => { await finishPending(this, id); return setLocked(this, id, on); }); }
  setInvites(id, on) { return runVault(this, id, async () => { await finishPending(this, id); return setInvites(this, id, on); }); }
  setMemberInvites(id, on) { return runVault(this, id, async () => { await finishPending(this, id); return setMemberInvites(this, id, on); }); }
  setMemberPins(id, on) { return runVault(this, id, async () => { await finishPending(this, id); return setMemberPins(this, id, on); }); }

  async status(id) {
    const { vaults, alias } = await this.registry.read();
    const entry = vaults[id];
    if (!entry) return null;
    const live = this.open.get(id);
    return {
      id, name: entry.name, root: entry.root, alias: alias || '',
      paused: this.paused.get(id) || this.notices.get(id) || null,
      online: live ? live.swarm.online : false,
      connected: live ? live.shared.online().length : 0,
      // Whether this computer has the vault running at all. Without it, every other field below is a
      // fail-safe default rather than a reading: no members, not the creator, locked. The Share
      // panel keys on this so it cannot report those defaults as facts about the vault.
      open: Boolean(live),
      // Out of step but still a member: the Share panel offers Resync now (resync above).
      stale: Boolean(live?.shared.authorityConflict) || [STALE_NOTICE, STALE_LOOKING].includes(this.notices.get(id)),
      removed: live?.shared.disabled === 'removed',
      restartRequired: !live && keyStoreUnready(this.paused.get(id) || ''),
      members: live ? live.shared.members().map(member => ({ ...member, administrator: live.shared.permissions.isAdmin(member.device) })) : [],
      ...permissionStatus(live),
      // Edits kept aside on this computer rather than lost (setAside.js), listed even while paused.
      ...(live && require('./contentAccess').access(live.shared).blocked ? { setAside: [], setAsideCount: 0 } : await setAside.list({ dataDir: this.dataDir, id })),
      problem: live?.shared.rotationProblem || live?.shared.continuationConflict || live?.shared.recoveryProblem || live?.shared.compatibilityProblems?.values().next().value || live?.shared.roster.problem || null,
    };
  }

  async list() {
    const { vaults } = await this.registry.read();
    return Promise.all(Object.keys(vaults).map((id) => this.status(id)));
  }

  close() {
    if (!this.closePromise) { this.closing = true; this.closePromise = this.#close(); }
    return this.closePromise;
  }
  async #close() {
    await drain(this);
    const all = [...this.open.values()]; this.open.clear();
    const results = await Promise.allSettled(all.map(dispose));
    const failures = results.filter(r => r.status === 'rejected').map(r => r.reason);
    if (failures.length) throw new AggregateError(failures, 'Some shared vaults could not finish closing');
  }
}

/** `.integra/shared.json`, written atomically into a real (not linked) `.integra` folder. */
async function writeMarker(root, { id, name, adminPublicKey }) {
  const dir = path.join(root, '.integra');
  await fs.mkdir(dir, { recursive: true });
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('The folder’s .integra is not a plain folder');
  const file = path.join(root, MARKER);
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, `${JSON.stringify({ v: 1, vaultId: id, name, adminPublicKey }, null, 2)}\n`, { flag: 'wx', mode: 0o644 });
    await fs.rename(temp, file);
  } finally { await fs.rm(temp, { force: true }); }
}

module.exports = { CollabService, COLORS };
