'use strict';
/*
 * Group invite codes and contact codes (plan 03 §5.5), and the direct spaces a contact code makes. A code holds the vault
 * key, so each goes from here straight to the clipboard; the window learns only that it is there.
 *
 * A direct space is a shared vault for two, kept in this app's own folder (`direct/<id>` beside the collab data), with
 * chat and calls and no notes of its own until the two add a shared folder. It is not in the launcher's list or the vault
 * switcher; the Community view lists it under Messages by the other person's name.
 */
const crypto = require('node:crypto');
const path = require('node:path');
const { app, clipboard } = require('electron');
const keys = require('./collab/keys');
const chat = require('./collab/chat');
const { blocked, channelState } = require('./collabChatIpc');

const ID = /^[0-9a-f]{32}$/;
const directRoot = () => path.join(app.getPath('userData'), 'direct', crypto.randomBytes(8).toString('hex'));

/** Joins a contact code into a new direct space. Used by every place a code can be pasted. */
async function joinDirect(service, invite, alias) {
  const decoded = keys.decodeInvite(invite);
  if (!decoded.direct) throw new Error('That is not a contact code');
  const name = keys.cleanAlias(alias || (await service.registry.read()).alias);
  const joined = await service.join({ invite, root: directRoot(), alias: name });
  return { direct: true, id: joined.id, name: joined.name };
}

/** What an invite is for, before anything is made: the vault's name and whether it is a contact code. */
function inspect(text) {
  try { const prefix = require('./networks/service').PREFIX; const d = keys.decodeInvite(typeof text === 'string' && text.startsWith(prefix) ? text.slice(prefix.length) : text); return { name: d.name, ...(d.direct ? { direct: true } : {}), ...(d.groups?.length ? { groups: d.groups.length } : {}) }; }
  catch (error) { return { error: error.message }; }
}

function registerCodesIpc({ ipcMain, service, current }) {
  /** A code that admits one person to this vault and into the named groups (administrators). */
  ipcMain.handle('collab:groupInvite', async (_e, groupIds) => {
    if (!Array.isArray(groupIds) || !groupIds.length || groupIds.length > keys.MAX_INVITE_GROUPS || !groupIds.every((g) => typeof g === 'string' && ID.test(g))) throw new Error('Choose the groups to invite into');
    const cur = await current();
    if (!cur) throw new Error('This vault is not shared');
    const why = blocked(cur.shared);
    if (why) throw new Error(why);
    clipboard.writeText(await service.invite(cur.id, { groups: groupIds }));
    return { copied: true };
  });

  /** A contact code: a new direct space with this person as its first member, and the code to the clipboard. */
  ipcMain.handle('collab:contactCode', async () => {
    const { alias } = await service.registry.read();
    if (!alias) throw new Error('Choose a name others will see first');
    const { id } = await service.createShared({ root: directRoot(), name: alias, alias, kind: 'direct' });
    try { clipboard.writeText(await service.invite(id, { direct: true })); } catch (error) { await service.leave(id).catch(() => {}); throw error; }
    return { copied: true, id };
  });

  ipcMain.handle('collab:joinContact', (_e, invite, alias) => {
    if (typeof invite !== 'string' || (alias !== undefined && typeof alias !== 'string')) throw new Error('Invalid contact code');
    return joinDirect(service, invite, alias);
  });

  /** The direct spaces on this computer: `{id, name, waiting, online}`, named for the other person. */
  ipcMain.handle('collab:directSpaces', async () => {
    const { vaults } = await service.registry.read();
    return Object.entries(vaults).filter(([, v]) => v.kind === 'direct').map(([id, v]) => {
      const shared = service.live(id), other = shared?.members().find((m) => !m.you);
      return { id, name: other?.alias || v.name, waiting: !other, online: Boolean(other?.online) };
    });
  });

  const direct = async (id) => {
    if (typeof id !== 'string' || !ID.test(id)) throw new Error('Invalid conversation');
    const kind = (await service.registry.read()).vaults[id]?.kind, shared = service.live(id);
    if (kind !== 'direct' || !shared) throw new Error('That conversation is not running on this computer');
    return shared;
  };
  ipcMain.handle('collab:directChat', async (_e, id) => channelState(await direct(id), id, ''));
  ipcMain.handle('collab:directSay', async (_e, id, text) => {
    if (typeof text !== 'string' || text.length > chat.MAX_TEXT * 2) throw new Error('Invalid message');
    const shared = await direct(id), why = blocked(shared);
    if (why) throw new Error(why);
    const { alias } = await service.registry.read();
    chat.writeMessage(shared.docs.index, id, shared.device, { id: crypto.randomBytes(16).toString('hex'), text, by: alias || 'Someone' });
    return channelState(shared, id, '');
  });
}

module.exports = { registerCodesIpc, joinDirect, inspect };
