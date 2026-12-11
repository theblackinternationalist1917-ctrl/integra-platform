'use strict';
/*
 * Comments on the open note of a shared vault (collab/noteComments.js), as the window sees them:
 * each thread with who wrote what, written into the vault's index here, and a `collab:comments`
 * nudge when they change.
 *
 * Who wrote a comment is shown as everywhere else in a shared vault (collabChatIpc.js): the name
 * and colour their device signed for itself in the members list, and the picture it signed
 * (collab/faces.js) — not the name inside the entry, which its writer could have set to anyone's.
 * A removed member's comments stay, under the name they were signed with, marked as removed.
 */
const crypto = require('node:crypto');
const comments = require('./collab/noteComments');
const keys = require('./collab/keys');
const { COLORS } = require('./collab/service');
const { author, pictures } = require('./collabChatIpc');
const { writeBlock } = require('./collab/writeBlock');
/** Why this computer may not write comments right now, or ''. */
const blocked = (shared) => writeBlock(shared, 'This shared vault is locked, so comments are read only');
const { sendToWindow } = require('./windowEvents');

const FILE = /^[0-9a-f]{32}$/;
const ID = /^[0-9a-f]{32}$/;

function threadsOf(shared, file) {
  const me = shared.device.publicKey.toString('hex'), admin = shared.permissions.isAdmin();
  const known = (from) => shared.roster.entry(from) || shared.roster.removed.has(from);
  const shown = (m) => ({ id: m.id, text: m.text, at: m.at, by: author(shared, m), you: m.from === me, canRemove: m.from === me || admin,
    color: keys.colorIndex(Buffer.from(m.from, 'hex'), COLORS), face: shared.roster.entry(m.from) ? m.from : '' });
  const out = [];
  for (const t of comments.readComments(shared.docs.index, shared.id, file)) {
    if (!known(t.from)) continue;
    const messages = [shown(t), ...t.replies.filter((r) => known(r.from)).map(shown)];
    out.push({ id: t.id, file: t.file, anchor: JSON.parse(t.a), quote: t.q, open: t.open, at: t.at, messages });
  }
  return out;
}

/** The open note's comments, and the pictures of the people who wrote them. */
function state(shared, file) {
  const threads = threadsOf(shared, file);
  return { file, threads, faces: pictures(shared, threads.map((t) => t.messages)), blocked: blocked(shared) };
}

function registerCommentsIpc({ ipcMain, current, getWindow, showing, service }) {
  const live = async () => {
    const cur = await current();
    if (!cur) throw new Error('This vault is not shared');
    return cur;
  };
  const writable = async () => {
    const cur = await live();
    const why = blocked(cur.shared);
    if (why) throw new Error(why);
    if (cur.shared.stopping) throw new Error('This shared vault is closing');
    return cur;
  };
  const check = (file, ...ids) => {
    if (typeof file !== 'string' || !FILE.test(file) || ids.some((id) => typeof id !== 'string' || !ID.test(id))) throw new Error('Invalid comment');
  };
  const by = async () => (await service.registry.read()).alias || 'Someone';
  // Alias lookup awaits disk I/O: recheck the same vault and its permissions afterwards.
  const writer = async () => {
    const cur = await writable(), alias = await by();
    const latest = await writable();
    if (latest.shared !== cur.shared) throw new Error('Vault changed; try again');
    return { shared: cur.shared, alias };
  };

  ipcMain.handle('collab:comments', async (_e, file) => {
    check(file);
    const cur = await current();
    return cur?.shared.docs?.index ? state(cur.shared, file) : { file, threads: [], faces: {}, blocked: '' };
  });

  ipcMain.handle('collab:commentAdd', async (_e, file, anchor, quote, text) => {
    check(file);
    if (typeof text !== 'string' || text.length > comments.MAX_TEXT * 2 || typeof quote !== 'string' || quote.length > 4000) throw new Error('Invalid comment');
    const { shared, alias } = await writer();
    const thread = comments.writeThread(shared.docs.index, shared.id, shared.device, { id: crypto.randomBytes(16).toString('hex'), file, anchor, quote, text, by: alias });
    return { id: thread.id, ...state(shared, file) };
  });

  ipcMain.handle('collab:commentReply', async (_e, file, to, text) => {
    check(file, to);
    if (typeof text !== 'string' || text.length > comments.MAX_TEXT * 2) throw new Error('Invalid comment');
    const { shared, alias } = await writer();
    comments.writeReply(shared.docs.index, shared.id, shared.device, { id: crypto.randomBytes(16).toString('hex'), file, to, text, by: alias });
    return state(shared, file);
  });

  ipcMain.handle('collab:commentResolve', async (_e, file, to, open) => {
    check(file, to);
    const { shared, alias } = await writer();
    comments.writeState(shared.docs.index, shared.id, shared.device, { file, to, open: open === true, by: alias });
    return state(shared, file);
  });

  ipcMain.handle('collab:commentRemove', async (_e, file, id) => {
    check(file, id);
    const { shared } = await writable();
    comments.removeEntry(shared.docs.index, shared.id, id, { device: shared.device, isAdmin: shared.permissions.isAdmin() });
    return state(shared, file);
  });

  /** Tells the window when comments changed — a burst of index updates is one nudge. */
  const last = new WeakMap(), timers = new WeakMap();
  return function wireComments(shared) {
    const nudge = () => {
      clearTimeout(timers.get(shared));
      timers.set(shared, setTimeout(() => {
        if (!showing(shared) || !shared.docs?.index) return;
        const index = shared.docs.index;
        let count = 0, newest = 0, sum = 0;
        if (index.share.has('comments')) for (const v of index.getMap('comments').values()) { count++; newest = Math.max(newest, Number(v?.at) || 0); sum += Number(v?.at) || 0; }
        const sign = `${count}:${newest}:${sum}:${blocked(shared)}`;
        if (sign === last.get(shared)) return;
        last.set(shared, sign);
        sendToWindow(getWindow(), 'collab:comments');
      }, 100));
      timers.get(shared).unref?.();
    };
    shared.on('doc', (docId) => { if (docId === 'index') nudge(); });
    shared.on('permission', nudge);
  };
}

module.exports = { registerCommentsIpc, state };
