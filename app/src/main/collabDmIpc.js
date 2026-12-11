'use strict';
/*
 * Private conversations as the window sees them (collab/dms.js): they sit in the chat list beside Everyone and
 * the groups, as channels `dm:<id>`, so the chat view, its call button and the call window serve them unchanged.
 * Ringing (plan 03 §5.3): a ring is a sealed message `{ring: {call, until}}` in the conversation; the others'
 * computers that are running show a notification and a banner until it is answered, declined or 45 seconds pass.
 */
const crypto = require('node:crypto');
const dms = require('./collab/dms');
const groups = require('./collab/groups');
const { sendToWindow } = require('./windowEvents');

const RING_MS = 45 * 1000;
const RINGS_PER_MINUTE = 10;
const DM = /^dm:([0-9a-f]{32})$/;

const me = (shared) => shared.device.publicKey.toString('hex');
const myPerson = (shared) => { const k = shared.roster.entry(me(shared)); return k ? groups.personOf(k) : null; };
const myDms = (shared) => { const p = myPerson(shared); return p ? dms.readDms(shared.docs.index).filter((c) => c.people.includes(p)) : []; };
const keyFor = (shared, conv) => dms.openKey(shared.docs.index, conv, shared.device);

/** The conversation a `dm:<id>` channel names, when this computer is in it; else null. */
function convOf(shared, channel) {
  const m = DM.exec(String(channel || ''));
  return m ? myDms(shared).find((c) => c.id === m[1]) || null : null;
}

/** A conversation's messages that check out and open, written by its people's devices, oldest first. */
function rawMessages(shared, conv) {
  const people = new Set(conv.people), key = keyFor(shared, conv);
  if (!key) return [];
  try {
    return dms.chat.readGroupChat(shared.docs.index, shared.id, conv.id, () => key).filter((m) => {
      const known = shared.roster.entry(m.from);
      return known ? people.has(groups.personOf(known)) : shared.roster.removed.has(m.from);
    });
  } finally { key.fill(0); }
}

function ringText(m, mine, now) {
  if (m.ring) return m.from === mine ? 'Called' : m.ring.until > now ? 'Calling…' : 'Missed call';
  if (m.declined) return m.from === mine ? 'You declined the call' : 'Declined the call';
  return m.text;
}

/** The chat-list rows and the open conversation, shaped like a group's (collabChatIpc.js channelState). */
function dmChannels(shared, h) {
  const everyone = h.people(shared), you = myPerson(shared), now = Date.now();
  const nameOf = (conv) => conv.people.filter((p) => p !== you).map((p) => everyone.find((x) => x.id === p)?.name || 'Someone who left').join(', ');
  return myDms(shared).map((conv) => {
    const list = rawMessages(shared, conv).map((m) => h.shown(shared, me(shared))({ ...m, text: ringText(m, me(shared), now) }));
    return { conv, row: { id: `dm:${conv.id}`, name: nameOf(conv), dm: true, people: conv.people.length, ...h.summary(list) }, list };
  });
}

function dmState(shared, base, channel, h) {
  const all = dmChannels(shared, h), found = all.find((x) => x.row.id === channel);
  const out = { ...base, channels: [...base.channels, ...all.map((x) => x.row)] };
  if (!found) return out;
  const keyless = keyFor(shared, found.conv) ? '' : 'This computer has not been given this conversation’s key yet — it arrives as soon as another of its people is online.';
  return { ...out, channel, dm: true, readers: h.people(shared, new Set(found.conv.people)).filter((p) => found.conv.people.includes(p.id)),
    messages: found.list, faces: h.pictures(shared, [found.list]), blocked: h.blocked(shared) || keyless };
}

/** Writes one message (text, a ring, or a declined ring) into a conversation this computer is in. */
function writeDm(shared, channel, { id = crypto.randomBytes(16).toString('hex'), text = '', voice = null, ring = null, declined = null, by }) {
  const conv = convOf(shared, channel);
  if (!conv) throw new Error('You are not in this conversation');
  const key = keyFor(shared, conv);
  if (!key) throw new Error('This computer has not been given this conversation’s key yet — it arrives as soon as another of its people is online.');
  try {
    dms.chat.writeGroupMessage(shared.docs.index, shared.id, shared.device, { id, groupId: conv.id, epoch: 0, key, text, voice, ring, declined, by,
      groups: new Set(dms.readDms(shared.docs.index).map((c) => c.id)) });
    return id;
  } finally { key.fill(0); }
}

function registerDmIpc({ ipcMain, service, current, getWindow, blocked }) {
  async function live() {
    const cur = await current();
    if (!cur) throw new Error('This vault is not shared');
    const why = blocked(cur.shared);
    if (why) throw new Error(why);
    return cur;
  }
  const alias = async () => (await service.registry.read()).alias || 'Someone';

  /** Start (or return) a private conversation with `people` (person ids from the chat's people list). */
  ipcMain.handle('collab:startDm', async (_e, people) => {
    if (!Array.isArray(people) || !people.length || people.length > dms.MAX_PEOPLE || !people.every((p) => typeof p === 'string' && /^(creator|[0-9a-f]{64})$/.test(p))) throw new Error('Choose who to write to');
    const { shared } = await live();
    return `dm:${dms.startDm(shared.docs.index, { people, device: shared.device, members: shared.roster.list() })}`;
  });

  const sent = []; // when this computer rang, for the per-minute cap
  ipcMain.handle('collab:ring', async (_e, channel) => {
    const { shared } = await live();
    const conv = convOf(shared, channel);
    if (!conv) throw new Error('You are not in this conversation');
    const now = Date.now();
    while (sent.length && sent[0] < now - 60000) sent.shift();
    if (sent.length >= RINGS_PER_MINUTE) throw new Error('You have rung a lot just now — wait a minute');
    // One live ring per conversation: a second press while it rings sends nothing new.
    if (rawMessages(shared, conv).some((m) => m.ring && m.from === me(shared) && m.ring.until > now)) return { ringing: true };
    sent.push(now);
    writeDm(shared, channel, { ring: { call: crypto.randomBytes(16).toString('hex'), until: now + RING_MS }, by: await alias() });
    return { ringing: true };
  });

  ipcMain.handle('collab:declineRing', async (_e, channel, call) => {
    if (typeof call !== 'string' || !/^[0-9a-f]{32}$/.test(call)) throw new Error('Invalid call');
    const { shared } = await live();
    writeDm(shared, channel, { declined: call, by: await alias() });
    return true;
  });

  /** Watches one running vault for rings meant for this computer: a notification and a banner, once each. */
  return function wireRings(shared) {
    const seen = new Set(), ended = new Set();
    const look = () => {
      if (shared.disabled || !shared.docs?.index?.share.has('dmChat')) return;
      const now = Date.now();
      for (const conv of myDms(shared)) {
        const list = rawMessages(shared, conv);
        const answered = new Set(list.filter((m) => m.declined).map((m) => m.declined));
        for (const m of list) {
          if (!m.ring || m.from === me(shared) || m.ring.until <= now || answered.has(m.ring.call) || seen.has(m.ring.call)) continue;
          seen.add(m.ring.call);
          const by = shared.roster.entry(m.from)?.member?.alias || m.by || 'Someone';
          const ring = { vault: shared.id, channel: `dm:${conv.id}`, call: m.ring.call, by, until: m.ring.until };
          sendToWindow(getWindow(), 'collab:ring', ring);
          const { Notification } = require('electron');
          if (Notification?.isSupported?.()) {
            const note = new Notification({ title: `${by} is calling`, body: 'Open Integra to join or decline' });
            note.on('click', () => { const w = getWindow(); if (w && !w.isDestroyed()) { w.show(); w.focus(); sendToWindow(w, 'collab:ring', ring); } });
            note.show();
          }
        }
        // A declined ring takes the banner away on the other computers of the same person too.
        for (const call of answered) if (seen.has(call) && !ended.has(call)) { ended.add(call); sendToWindow(getWindow(), 'collab:ringEnded', { call }); }
      }
    };
    shared.on('doc', (docId) => { if (docId === 'index') look(); });
  };
}

/** A conversation's messages as stored (for a retried voice note), or [] when this computer is not in it. */
const readDm = (shared, channel) => { const conv = convOf(shared, channel); return conv ? rawMessages(shared, conv) : []; };

module.exports = { registerDmIpc, dmState, writeDm, readDm, convOf, DM };
