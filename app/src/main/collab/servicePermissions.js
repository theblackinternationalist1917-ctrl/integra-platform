'use strict';
/* Synchronous write checks cannot wait for registry or network startup. Unknown shared
 * authority, moved markers, paused vaults and overlapping directory operations fail closed. */
const fs = require('node:fs');
const path = require('node:path');
const { cleanPath, pathKey } = require('./paths');
const DEVICE = /^[0-9a-f]{64}$/;
const inside = (parent, child) => {
  const rel = path.relative(parent, child);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};
const deny = (reason, extra = {}) => ({ allowed: false, shared: true, locked: true, readOnly: false,
  isAdmin: false, isCreator: false, policyHash: null, reason, ...extra });

function canonical(value) {
  let existing = value;
  for (;;) {
    try { return path.resolve(fs.realpathSync.native(existing), path.relative(existing, value)); }
    catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      const parent = path.dirname(existing);
      if (parent === existing) throw error;
      existing = parent;
    }
  }
}
function marked(dir) {
  try { fs.lstatSync(path.join(dir, '.integra', 'shared.json')); return true; }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false; throw error; }
}

class ServicePermissions {
  constructor(service) { this.service = service; this.roots = new Map(); this.started = false; }
  load(vaults) { this.roots = new Map(Object.entries(vaults)); this.started = true; }
  remember(id, entry) { this.roots.set(id, entry); }
  forget(id) { this.roots.delete(id); }

  permission(root, relPath, options = {}) {
    if (!this.started) return deny('Wait for shared-vault registration checks');
    try {
      if (typeof root !== 'string' || !path.isAbsolute(root) || typeof relPath !== 'string') return deny('Invalid vault write path');
      const source = canonical(root), lexical = path.resolve(root, relPath);
      if (!inside(path.resolve(root), lexical)) return deny('Write path leaves the vault');
      const target = canonical(lexical), scopes = [];
      if (!inside(source, target)) return deny('Write path leaves the opened vault');
      const knownRoots = new Set();
      for (const [id, entry] of this.roots) {
        const sharedRoot = canonical(entry.root); knownRoots.add(sharedRoot);
        if (inside(sharedRoot, target)) scopes.push({ id, entry, root: sharedRoot });
        else if (options.tree && inside(target, sharedRoot)) return deny('This directory contains a shared vault; change its files within that vault');
      }
      if (scopes.length > 1) return deny('Overlapping shared vaults have conflicting write authority');
      let directory = target;
      try { if (!fs.lstatSync(directory).isDirectory()) directory = path.dirname(directory); }
      catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') directory = path.dirname(directory); else throw error; }
      for (let dir = directory; ; dir = path.dirname(dir)) {
        if (marked(dir) && !knownRoots.has(dir)) return deny('This shared folder is not running on this computer; verified permissions are required');
        if (dir === path.dirname(dir)) break;
      }
      if (options.tree) {
        const pending = [target];
        while (pending.length) {
          const dir = pending.pop();
          let stat;
          try { stat = fs.lstatSync(dir); }
          catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') continue; throw error; }
          if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
          if (marked(dir) && !knownRoots.has(dir)) return deny('This directory contains a shared folder with unverified permissions');
          for (const child of fs.readdirSync(dir, { withFileTypes: true })) if (child.isDirectory() && !child.isSymbolicLink()) pending.push(path.join(dir, child.name));
        }
      }
      if (!scopes.length) return { allowed: true, shared: false, locked: false, readOnly: false,
        isAdmin: false, isCreator: false, policyHash: null, reason: '' };
      const scope = scopes[0], live = this.service.open.get(scope.id), p = live?.shared.permissions;
      const context = { policyHash: p?.hash || null, isAdmin: Boolean(p?.isAdmin()), isCreator: Boolean(p?.isCreator) };
      if (!live || this.service.paused.has(scope.id) || this.service.notices.has(scope.id)) return deny('This shared vault is paused; verified permissions are required', context);
      const stat = fs.statSync(scope.root);
      if ((scope.entry.dev !== undefined && stat.dev !== scope.entry.dev) || (scope.entry.ino !== undefined && stat.ino !== scope.entry.ino)) return deny('The shared vault folder was replaced', context);
      return live.shared.permission(path.relative(scope.root, target).split(path.sep).join('/'), options);
    } catch { return deny('Shared-vault write authority could not be verified'); }
  }
}

function active(service, id, creator = false) {
  const live = service.open.get(id), p = live?.shared.permissions;
  if (!live || service.paused.has(id) || service.notices.has(id)) throw new Error('This shared vault is not running on this computer');
  if (!p?.ready || p.busy) throw new Error('Wait for verified shared-vault permissions');
  if (creator ? !p.isCreator : !p.isAdmin()) throw new Error(creator ? 'Only the creator can designate administrators' : 'Only the creator or a designated administrator can change permissions');
  return live.shared;
}

async function setAdmin(service, id, device, on) {
  if (!DEVICE.test(device) || typeof on !== 'boolean') throw new Error('Choose a member device and administrator setting');
  const shared = active(service, id, true), member = shared.members().find(m => m.device === device);
  if (!member || member.creator) throw new Error('Choose a non-creator member device');
  const admins = new Set(shared.permissions.roles.admins);
  if (on) admins.add(device); else admins.delete(device);
  await shared.changePermissions({ admins: [...admins] }); service.emit('changed', id);
  return service.status(id);
}
async function setReadOnly(service, id, name, on) {
  if (typeof on !== 'boolean') throw new Error('Invalid file protection setting');
  const rel = cleanPath(name), shared = active(service, id);
  const docId = rel && shared.docs.byPath(shared.bridge.layout()).get(pathKey(rel));
  if (!docId) throw new Error('That file is not in this shared vault');
  const readOnly = new Set(shared.permissions.readOnly);
  if (on) readOnly.add(docId); else readOnly.delete(docId);
  await shared.changePermissions({ readOnly: [...readOnly] }); service.emit('changed', id);
  return service.status(id);
}
async function setLocked(service, id, on) {
  if (typeof on !== 'boolean') throw new Error('Invalid vault lockdown setting');
  await active(service, id).changePermissions({ locked: on }); service.emit('changed', id);
  return service.status(id);
}
/** Whether every member, not only administrators, may add General Pins (groupPins.js). */
async function setMemberPins(service, id, on) {
  if (typeof on !== 'boolean') throw new Error('Invalid General Pins setting');
  await active(service, id).changePermissions({ memberPins: on }); service.emit('changed', id);
  return service.status(id);
}
/** Whether members may invite people. On by default; an administrator can cut every invitation. */
async function setInvites(service, id, on) {
  if (typeof on !== 'boolean') throw new Error('Invalid invitations setting');
  await active(service, id).changePermissions({ invitesOff: !on }); service.emit('changed', id);
  return service.status(id);
}
/** Whether every member, not only administrators, may make invitation codes (delegation.js, peerContinuity.js). */
async function setMemberInvites(service, id, on) {
  if (typeof on !== 'boolean') throw new Error('Invalid invitations setting');
  await active(service, id).changePermissions({ memberInvites: on }); service.emit('changed', id);
  return service.status(id);
}
async function clearAdministrators(service, id, going) {
  const shared = active(service, id, true), previous = shared.permissions.roles.admins;
  const admins = previous.filter(device => !going.includes(device));
  // Every removal establishes a new authenticated checkpoint. Otherwise an offline
  // courier's legitimate old receipts from the removed author would poison catch-up.
  await shared.changePermissions({ admins });
}
/** Files in the folder the vault is not sharing, and why: the first 200, sorted, and how many in all. */
function notSharedStatus(shared) {
  const all = [...(shared?.bridge?.notShared || new Map())].sort(([a], [b]) => a.localeCompare(b));
  return { notShared: all.slice(0, 200).map(([path, reason]) => ({ path, reason })), notSharedCount: all.length };
}

function permissionStatus(live) {
  const shared = live?.shared, p = shared?.permissions, readOnly = p?.readOnly;
  const recovery = shared ? require('./contentAccess').access(shared) : null;
  if (recovery?.blocked) return { recovery, permissionsReady: false, locked: true, permissions: [], notShared: [], notSharedCount: 0, materializationProblems: [], isCreator: Boolean(p?.isCreator), isAdmin: Boolean(p?.isAdmin()) };
  return { ...notSharedStatus(shared),
    recovery,
    pathPolicyVersion: 2,
    renamedPaths: shared?.docs.pathMigrations ? shared.docs.pathMigrations().slice(0, 200) : [],
    materializationReady: shared ? shared.bridge?.materializationProblems?.size === 0 : false,
    materializationProblems: [...(shared?.bridge?.materializationProblems?.values() || [])].slice(0, 200),
    networkReadOnly: shared ? !require('./network').canWrite(shared) : false, isCreator: Boolean(p?.isCreator), isAdmin: Boolean(p?.isAdmin()), locked: p?.locked ?? true, memberPins: Boolean(p?.memberPins), invitesOff: Boolean(p?.invitesOff), memberInvites: Boolean(p?.memberInvites), recovery: shared?.roster && shared.recoveryRequests ? require('./quorum').status(shared) : null, authorityGeneration: shared ? require('./authorityChain').generationOf(shared.adminPublicKey) : 0, canManageMembers: Boolean(shared?.device && shared.roster && require('./grantIssue').has(shared, shared.device.publicKey.toString('hex'), 'administer')),
    permissionsReady: p?.ready === true && !p.busy, policyHash: p?.hash || null,
    permissions: shared ? [...shared.docs.layout()].map(([docId, name]) => ({ docId, path: name, readOnly: Boolean(readOnly?.has(docId)) })) : [] };
}

module.exports = { ServicePermissions, setAdmin, setReadOnly, setLocked, setMemberPins, setInvites, setMemberInvites, clearAdministrators, permissionStatus };
