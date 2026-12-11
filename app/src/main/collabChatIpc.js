'use strict';
/*
 * The chat of the vault the window has open (collab/chat.js), as the window sees it: the
 * messages, sent ones written into the vault's index here, and a `collab:chat` nudge when they change.
 *
 * Who wrote a message is shown only for a device the vault admitted (the roster knows it, or
 * removed it): a signature proves which key wrote it, the roster that the key belonged to a member.
 * The name shown is the one that device signed for itself in the members list — the one the Share
 * panel shows — not the name inside the message, which its writer could have set to anyone's.
 * Only a removed member's messages, whose device the list no longer holds, keep the name they
 * were signed with, marked as removed. The picture beside a message is the one its device signed
 * for itself (collab/faces.js), and a removed member's messages have none: each message names its
 * writer's device (`face`), and the chat carries each picture once (`faces`).
 */
const crypto = require('node:crypto');
const chat = require('./collab/chat');
const groupChat = require('./collab/groupChat');
const groups = require('./collab/groups');
const faces = require('./collab/faces');
const keys = require('./collab/keys');
const { COLORS } = require('./collab/service');
const { writeBlock } = require('./collab/writeBlock');
const { sendToWindow } = require('./windowEvents');
const dmIpc = require('./collabDmIpc');
const CHANNEL = /^(dm:)?[0-9a-f]{32}$/;

/** Why this computer may not write to a vault's chat right now, or ''. */
const blocked = (shared) => writeBlock(shared, 'This shared vault is locked, so its chat is read only');

function author(shared, m) {
  const known = shared.roster.entry(m.from);
  if (known) return keys.cleanName(known.member?.alias) || 'Someone';
  return `${m.by || 'Someone'} (removed)`;
}

const shown = (shared, me) => (m) => ({ id: m.id, text: m.text, ...(m.voice ? {voice:m.voice} : {}), at: m.at, by: author(shared, m), you: m.from === me,
  color: keys.colorIndex(Buffer.from(m.from, 'hex'), COLORS), face: shared.roster.entry(m.from) ? m.from : '' });

/** The pictures of the writers in `lists` that have one: device -> base64. A message's `face` is '' when it has none. */
function pictures(shared, lists) {
  const all = faces.readFaces(shared.docs.index, shared.id), out = {};
  for (const list of lists) {
    for (const m of list) {
      if (m.face && all.has(m.face)) out[m.face] = all.get(m.face);
      else m.face = '';
    }
  }
  return out;
}

function messages(shared) {
  const me = shared.device.publicKey.toString('hex');
  return chat.readChat(shared.docs.index, shared.id)
    .filter((m) => shared.roster.entry(m.from) || shared.roster.removed.has(m.from))
    .map(shown(shared, me));
}

/** This device's person in the vault (groups.js): `creator`, or the ticket it joined with. */
const myPerson = (shared) => { const k = shared.roster.entry(shared.device.publicKey.toString('hex')); return k ? groups.personOf(k) : null; };

/** The groups this computer may read: its person's, or every group for an administrator. */
function myGroups(shared) {
  const admin = shared.permissions.isAdmin(), person = myPerson(shared);
  return groups.readGroups(shared.docs.index).filter((g) => admin || g.people.includes(person));
}

/**
 * A group's messages this computer can open. A message counts if its writer is in the group, or
 * an administrator, or it was written under an earlier key before the group's people last changed
 * (someone taken out keeps the old key, and cannot add to what the group reads now).
 */
function groupMessages(shared, group) {
  const me = shared.device.publicKey.toString('hex'), people = new Set(group.people);
  return groupChat.readGroupChat(shared.docs.index, shared.id, group.id, (e) => groups.openKey(shared.docs.index, group, e, shared.device))
    .filter((m) => {
      const known = shared.roster.entry(m.from);
      if (!known && !shared.roster.removed.has(m.from)) return false;
      const member = known && (people.has(groups.personOf(known)) || shared.permissions.isAdmin(m.from));
      return member || (m.e < group.epoch && m.at <= group.since);
    })
    .map(shown(shared, me));
}

/**
 * One row per person: their names (one per device, as each device signed it), their colour, and
 * whether it is you or an administrator — who reads every group whether or not they are in it.
 */
function people(shared, only = null) {
  const out = new Map();
  for (const m of shared.members()) {
    const id = m.creator ? 'creator' : m.invite;
    if (!id) continue;
    const administrator = shared.permissions.isAdmin(m.device);
    if (only && !only.has(id) && !administrator) continue;
    const p = out.get(id) || { id, names: new Set(), color: m.color, you: false, administrator: false, face: '' };
    p.names.add(m.alias);
    if (m.you) { p.you = true; p.color = m.color; }
    if (m.face && (m.you || !p.face)) p.face = m.face; // a person's picture: this computer's, else one of theirs
    p.administrator ||= administrator;
    out.set(id, p);
  }
  return [...out.values()].map((p) => ({ id: p.id, name: [...p.names].join(' / '), color: p.color, you: p.you, administrator: p.administrator, face: p.face }))
    .sort((a, b) => (b.you - a.you) || a.name.localeCompare(b.name));
}

/** A chat's last message, for its row in the list, and when someone else last wrote there (for its dot). */
function summary(list) {
  const last = list.at(-1), theirs = list.filter((m) => !m.you).at(-1);
  const text = last?.voice ? 'Voice note' : last ? last.text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`>#~|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 160) : '';
  return { last: last ? { by: last.you ? 'You' : last.by, text, at: last.at } : null, newest: theirs?.at || 0 };
}

/**
 * One chat as the window sees it — '' is everyone; otherwise one of this computer's groups — and
 * every chat this computer may read, each with its last message, for the list of chats.
 */
function channelState(shared, id, channel = '') {
  const mine = myGroups(shared), everyone = messages(shared);
  const lists = new Map(mine.map((g) => [g.id, groupMessages(shared, g)]));
  const channels = [{ id: '', name: 'Everyone', ...summary(everyone) },
    ...mine.map((g) => ({ id: g.id, name: g.name, people: g.people.length, ...summary(lists.get(g.id)) }))];
  // The vault's other groups, by name only, so the list can show them as ones you are not in.
  const others = groups.readGroups(shared.docs.index).filter((g) => !lists.has(g.id)).map((g) => ({ id: g.id, name: g.name }));
  const base = { vault: id, voiceContext: { policy:shared.permissions.hash, continuation:shared.continuation, epoch:shared.epoch, groupEpoch:null }, channels, others, canManage: shared.permissions.isAdmin() };
  if (channel.startsWith('dm:') || shared.docs.index.share.has('dms')) {
    const withDms = dmIpc.dmState(shared, base, channel, { people, shown, summary, pictures, blocked });
    if (withDms.dm) return withDms;
    base.channels = withDms.channels;
  }
  const group = channel ? mine.find((g) => g.id === channel) : null;
  base.voiceContext.groupEpoch=group?.epoch??null;
  if (!group) return { ...base, channel: '', messages: everyone, faces: pictures(shared, [everyone]), blocked: blocked(shared) };
  const keyless = groups.openKey(shared.docs.index, group, group.epoch, shared.device) ? ''
    : 'This computer has not been given this group’s key yet — it arrives as soon as another member of the group is online.';
  // Who reads it — its people, and the administrators — for the line over its messages.
  const readers = people(shared, new Set(group.people));
  return { ...base, channel: group.id, readers, messages: lists.get(group.id), faces: pictures(shared, [lists.get(group.id)]), blocked: blocked(shared) || keyless };
}

function registerChatIpc({ ipcMain, service, current, getWindow, showing, vault = null }) {
  /** The open vault's chat: `{vault, messages, blocked}`, or null when it is not a shared vault. */
  ipcMain.handle('collab:chat', async (_e, channel = '') => {
    if (typeof channel !== 'string' || (channel && !CHANNEL.test(channel))) throw new Error('Invalid chat');
    const cur = await current();
    if (!cur) {
      // A shared vault that is not running (paused: the key store not yet allowed, a folder moved…):
      // its chat is there to open, and says why it cannot be read or written now.
      const id = vault?.isOpen ? await service.forRoot(vault.root) : null;
      if (!id) return null;
      const why = service.paused.get(id) || service.notices.get(id) || 'it is still starting';
      return { vault: id, channel: '', channels: [{ id: '', name: 'Everyone' }], messages: [], paused: true, blocked: `This shared vault is paused (${why}), so its chat cannot be read or sent. The Share panel can resume it.` };
    }
    return channelState(cur.shared, cur.id, channel);
  });

  ipcMain.handle('collab:say', async (_e, text, channel = '') => {
    if (typeof text !== 'string' || text.length > chat.MAX_TEXT * 2) throw new Error('Invalid message');
    if (typeof channel !== 'string' || (channel && !CHANNEL.test(channel))) throw new Error('Invalid chat');
    const cur = await current();
    if (!cur) throw new Error('This vault is not shared');
    const why = blocked(cur.shared);
    if (why) throw new Error(why);
    const { alias } = await service.registry.read();
    const { shared } = cur, index = shared.docs.index, id = crypto.randomBytes(16).toString('hex');
    if (!channel) chat.writeMessage(index, cur.id, shared.device, { id, text, by: alias || 'Someone' });
    else if (channel.startsWith('dm:')) dmIpc.writeDm(shared, channel, { text, by: alias || 'Someone' });
    else {
      const group = myGroups(shared).find((g) => g.id === channel);
      if (!group) throw new Error('You are not in this group');
      const key = groups.openKey(index, group, group.epoch, shared.device);
      if (!key) throw new Error('This computer has not been given this group’s key yet — it arrives as soon as another member of the group is online.');
      groupChat.writeGroupMessage(index, cur.id, shared.device, { id, groupId: group.id, epoch: group.epoch, key, text, by: alias || 'Someone',
        groups: new Set(groups.readGroups(index).map((g) => g.id)) });
    }
    return channelState(shared, cur.id, channel);
  });

  require('./collabVoiceIpc').registerVoiceIpc({ipcMain,service,current,channelState,myGroups,blocked});
  const wireRings = dmIpc.registerDmIpc({ ipcMain, service, current, getWindow, blocked });

  /** Tells the window when the chat it shows changed — a burst of index updates is one nudge. */
  const last = new WeakMap(), timers = new WeakMap();
  return function wireChat(shared) {
    const nudge = () => {
      clearTimeout(timers.get(shared));
      timers.set(shared, setTimeout(() => {
        if (!showing(shared) || !shared.docs?.index) return;
        const list = chat.readChat(shared.docs.index, shared.id);
        const index = shared.docs.index;
        const rooms = ['groups', 'groupKeys', 'groupChat', 'dms', 'dmKeys', 'dmChat'].map((r) => (index.share.has(r) ? index.getMap(r).size : 0)).join(',');
        let newest = 0; // a full group chat keeps its size as it turns over
        for (const root of ['groupChat', 'dmChat']) if (index.share.has(root)) for (const v of index.getMap(root).values()) newest = Math.max(newest, Number(v?.at) || 0);
        let pictured = 0; // a member's new picture: its entry's time
        if (index.share.has('faces')) for (const v of index.getMap('faces').values()) pictured = Math.max(pictured, Number(v?.at) || 0);
        const sign = `${list.length}:${list.at(-1)?.id || ''}:${rooms}:${newest}:${pictured}:${blocked(shared)}`;
        if (sign === last.get(shared)) return;
        last.set(shared, sign);
        sendToWindow(getWindow(), 'collab:chat');
      }, 100));
      timers.get(shared).unref?.();
    };
    shared.on('doc', (docId) => { if (docId === 'index') nudge(); });
    shared.on('permission', nudge);
    wireRings(shared);
  };
}

module.exports = { registerChatIpc, blocked, messages, myGroups, channelState, people, author, pictures };
