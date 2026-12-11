'use strict';
/*
 * Groups in the shared vault the window has open (collab/groups.js): who is in which, and making,
 * changing and deleting them — the creator's and administrators' work, checked here and again by
 * every member. Also, for every running shared vault whether or not a window shows it, the quiet
 * work that keeps groups readable: handing each group's key to the devices of the group that lack
 * it (groups.heal), a moment after anything in the vault's index changes.
 */
const groups = require('./collab/groups');
const groupChat = require('./collab/groupChat');
const { blocked, people } = require('./collabChatIpc');

const HEAL_MS = 1200;
const ID = /^[0-9a-f]{32}$/;

/** The people of the vault — one per invite code, as the Share panel lists them — and its groups. */
function groupState(shared) {
  return {
    enabled: !!shared.workflows?.checkpoint, creator: !!shared.permissions.isCreator,
    vault: shared.id, person: groups.personOf(shared.roster.entry(shared.device.publicKey.toString('hex')) || {}),
    canManage: shared.permissions.isAdmin(),
    blocked: blocked(shared),
    people: people(shared),
    groups: groups.readGroups(shared.docs.index).map((g) => ({ id: g.id, name: g.name, people: g.people, home: g.home || { version: 1, parent: null, archived: false, overview: '', revision: -1 } })),
  };
}

const context = (shared) => ({ device: shared.device, members: shared.roster.list(), isAdmin: (d) => shared.permissions.isAdmin(d) });

function registerGroupsIpc({ ipcMain, current, dialog, getWindow }) {
  require('./collabAccessIpc').registerAccessIpc({ ipcMain, current });
  async function manager() {
    const cur = await current();
    if (!cur) throw new Error('This vault is not shared');
    const why = blocked(cur.shared);
    if (why) throw new Error(why);
    if (!cur.shared.permissions.isAdmin()) throw new Error('Only the creator or an administrator can manage groups');
    return cur;
  }

  ipcMain.handle('collab:groups', async () => {
    const cur = await current();
    return cur ? groupState(cur.shared) : null;
  });

  /** Make a group (`id` empty) or change one: `{id, name, people}`, people being person ids. */
  ipcMain.handle('collab:saveGroup', async (_e, change) => {
    if (JSON.stringify(change || {}).length > 32000) throw new Error('Group metadata too large');
    if (!change || typeof change !== 'object' || (change.id && !ID.test(change.id)) || typeof change.name !== 'string' || change.name.length > 200
        || !Array.isArray(change.people) || change.people.length > 1000) throw new Error('Invalid group');
    const { shared } = await manager();
    const known = new Set(groupState(shared).people.map((p) => p.id));
    const old = change.id ? groups.readGroups(shared.docs.index).find((g) => g.id === change.id) : null;
    // People who are not listed now (away a long time, say) stay in a group they were in.
    const people = change.people.filter((p) => known.has(p) || old?.people.includes(p));
    if (old?.home && change.expectedRevision !== old.home.revision) throw new Error('Group changed; reload before editing');
    if (change.home !== undefined) {
      if (!shared.workflows?.checkpoint) throw new Error('The vault creator must enable shared workflows before changing group homes');
      if (!change.home || Object.keys(change.home).some(k => !['version', 'parent', 'archived', 'overview', 'revision'].includes(k))) throw new Error('Invalid group home');
      if (change.expectedRevision !== (old?.home?.revision ?? -1)) throw new Error('Group changed; reload before editing');
    }
    const id = groups.saveGroup(shared.docs.index, { id: change.id || null, name: change.name, people, ...(change.home ? { home: change.home, expectedRevision: change.expectedRevision } : {}), ...context(shared) });
    if (change.home || old?.home) for (const peer of shared.peers) if (peer.groupHomesVersion !== 1) peer.close('Update Integra to use group homes');
    return { id, ...groupState(shared) };
  });

  ipcMain.handle('collab:deleteGroup', async (_e, id) => {
    if (typeof id !== 'string' || !ID.test(id)) throw new Error('Invalid group');
    const { shared } = await manager();
    const group = groups.readGroups(shared.docs.index).find((g) => g.id === id);
    if (!group) throw new Error('That group no longer exists');
    if ([...(shared.workflows?.manifests.values() || [])].some(r => r.plan.group === id)) throw new Error('Archive this group to retain its plans and history');
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: 'warning', buttons: ['Cancel', 'Delete group'], defaultId: 0, cancelId: 0,
      message: `Delete the group “${group.name}”?`,
      detail: 'Its chat is deleted for everyone in the vault. The vault’s notes are not touched.',
    });
    if (response !== 1) throw new Error('Delete cancelled');
    const inUse = require('./collab/areas').groupInUse(id, shared.permissions.areas);
    if (inUse) throw new Error(inUse);
    groups.deleteGroup(shared.docs.index, id, groupChat.deleteGroupChat);
    return groupState(shared);
  });

  /** Keeps one running vault's groups readable: hands on keys after its index changes. */
  return function wireGroups(shared) {
    let timer = null;
    const soon = () => {
      if (timer) return;
      // A little apart on each computer, so the members online do not all hand on the same key at once.
      timer = setTimeout(() => {
        timer = null;
        if (shared.disabled || blocked(shared) || !shared.docs?.index) return;
        try {
          if (shared.docs.index.share.has('claims')) require('./collab/inviteClaims').applyClaims(shared.docs.index, { vaultId: shared.id, memberInvites: shared.permissions.memberInvites, ...context(shared) });
          if (shared.docs.index.share.has('groups')) groups.heal(shared.docs.index, context(shared));
          if (shared.docs.index.share.has('dms')) require('./collab/dms').heal(shared.docs.index, context(shared));
          require('./collabAccessIpc').healAreas(shared);
        } catch (error) { shared.emit('problem', error); }
      }, HEAL_MS + Math.floor(Math.random() * HEAL_MS));
      timer.unref?.();
    };
    shared.on('doc', (docId) => {
      if (docId !== 'index') return;
      if (groups.readGroups(shared.docs.index).some(g => g.home)) for (const peer of shared.peers)
        if (peer.groupHomesVersion !== 1) peer.close('Update Integra to use group homes');
      soon();
    });
    shared.on('permission', soon);
    shared.on('peers', soon);
    soon();
  };
}

module.exports = { registerGroupsIpc, groupState };
