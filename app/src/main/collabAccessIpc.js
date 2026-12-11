'use strict';
/*
 * Folder access of the shared vault the window has open (collab/areas.js): who may read or write
 * which folder. The creator's and administrators' work, signed into the vault's
 * permissions and checked again by every member. A new area's key is sealed to its readers in the index first, then the
 * policy that names it is signed, so no member ever holds a policy whose key nobody has.
 */
const areas = require('./collab/areas');
const groups = require('./collab/groups');
const { blocked, people } = require('./collabChatIpc');

const ID = /^[0-9a-f]{32}$/;
const members = (shared) => shared.roster.list();
const ctxOf = areas.sharedContext;

/** What the access sheet shows: the areas, the groups and people they can name. */
function accessState(shared) {
  const p = shared.permissions, me = groups.personOf(shared.roster.entry(shared.device.publicKey.toString('hex')) || {});
  const ctx = ctxOf(shared), every = areas.everyoneOf(members(shared));
  return {
    canManage: p.isAdmin(), vault: shared.id,
    areas: p.areas.map((a) => ({ id: a.id, folder: a.folder, name: a.name, read: a.read, write: a.write, strict: a.strict, epoch: a.epoch,
      mine: areas.accessOf(a, me, ctx, every), readers: areas.readerDevices(a, ctx, members(shared)).length })),
    groups: groups.readGroups(shared.docs.index).map((g) => ({ id: g.id, name: g.name })),
    people: people(shared),
  };
}

/** Saves one area: seals its new key first (when it has one), then signs the policy. Returns the new state. */
async function saveArea(shared, edit) {
  const p = shared.permissions;
  if (areas.areaFor(p.areas.filter((a) => a.id !== edit.id), `${edit.folder}/x`) || p.areas.some((a) => a.id !== edit.id && a.folder.startsWith(`${edit.folder}/`))) {
    const other = areas.areaFor(p.areas, `${edit.folder}/x`) || p.areas.find((a) => a.folder.startsWith(`${edit.folder}/`));
    throw new Error(`Already inside ${other.name}`);
  }
  const rows = members(shared);
  const next = areas.saveArea(p.areas, edit, { ctx: ctxOf(shared), members: rows });
  if (next.key) {
    areas.giveKey(shared.docs.index, next.area, next.key, { device: shared.device, members: rows, ctx: ctxOf(shared, { areas: next.areas }) });
    next.key.fill(0);
  }
  await shared.changePermissions({ areas: next.areas });
  return accessState(shared);
}

function registerAccessIpc({ ipcMain, current }) {
  async function manager() {
    const cur = await current();
    if (!cur) throw new Error('This vault is not shared');
    const why = blocked(cur.shared);
    if (why) throw new Error(why);
    if (!cur.shared.permissions.isAdmin()) throw new Error('Only the creator or an administrator can change who can open folders');
    return cur.shared;
  }
  const text = (v, max = 400) => { if (typeof v !== 'string' || v.length > max) throw new Error('Invalid access'); return v; };
  const list = (v) => { if (!Array.isArray(v) || v.length > 200) throw new Error('Invalid access'); return v.map((x) => text(x, 100)); };
  ipcMain.handle('collab:access', async () => { const cur = await current(); return cur ? accessState(cur.shared) : null; });
  ipcMain.handle('collab:accessSave', async (_e, edit) => {
    const shared = await manager();
    if (!edit || typeof edit !== 'object') throw new Error('Invalid access');
    return saveArea(shared, { id: edit.id == null ? null : text(edit.id, 32), folder: text(edit.folder), name: text(edit.name, 200), read: list(edit.read), write: list(edit.write), strict: edit.strict === true });
  });
  ipcMain.handle('collab:accessRemove', async (_e, id) => {
    const shared = await manager();
    if (typeof id !== 'string' || !ID.test(id)) throw new Error('Invalid access');
    await shared.changePermissions({ areas: areas.removeArea(shared.permissions.areas, id) });
    return accessState(shared);
  });
}

/** The quiet part: hands each area's key on to the readers that lack it (groups wiring calls this with the index). */
function healAreas(shared) {
  if (!shared.permissions.areas.length && !shared.permissions.everyone) return 0;
  const given = areas.heal(shared.docs.index, { device: shared.device, members: members(shared), ctx: ctxOf(shared) });
  const gate = require('./collab/areaAccess').gateFor(shared), me = shared.device.publicKey.toString('hex');
  rewantBlobs(shared);
  return given + shared.docs.sealPaths('local', (rel) => gate.accessTo(me, rel) === 'write');
}

/** A file that arrived sealed under a key this device lacked was dropped; once the key is here, ask for it again. */
function rewantBlobs(shared) {
  const transport = shared.runtime?.transport;
  if (!transport?.holdsBlobKey || !shared.blobWants?.size) return;
  for (const [fileId, hash] of shared.blobWants) {
    const entry = shared.docs.entry(fileId);
    if (!entry || entry.hash !== hash || !transport.holdsBlobKey(entry)) continue;
    for (const peer of shared.peers) if (peer.authed) peer.wantBlob(fileId, hash);
  }
}

module.exports = { registerAccessIpc, healAreas, rewantBlobs, accessState, saveArea };
