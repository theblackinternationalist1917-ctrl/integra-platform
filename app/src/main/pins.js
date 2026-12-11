'use strict';
/*
 * Pinned notes, per vault: each person's own pins — named, grouped and ordered as they like — and
 * the vault's General Pins (pinboard.js has the shape and every change).
 *
 * Own pins live in Integra's state (never in the vault), so a shared vault's are each person's.
 * General Pins of a shared vault are the vault's, kept in its index for every member, with its
 * name (collab/groupPins.js, through `shared` — collabPins.js); a local vault's are kept here
 * beside its own pins, and carried into the vault's index when it is shared. Pins kept here follow
 * their note through a rename or a move — of the note, or of a folder above it — and go when the
 * note goes to the Trash (a shared vault's General Pins follow by file id instead).
 *
 *   state.pinboard = { "<vault root>": { ownName, lastGroup, own, general, generalName } }
 *   (state.pins and state.generalPins, the flat lists kept before, are read once and dropped)
 */
const board = require('./pinboard');

const EDITS = new Set(['pin', 'title', 'newGroup', 'renameGroup', 'open', 'ungroup', 'move', 'ownName']);

function registerPins({ ipcMain, vault, loadState, saveState, shared = null, getWindow = () => null }) {
  let queue = Promise.resolve();
  /** One change at a time, read and written whole, for the open vault: `fn(board)` returns `{board, …}`. */
  const change = (fn) => {
    const run = async () => {
      if (!vault.isOpen) return { board: board.readBoard({}) };
      const state = await loadState();
      const root = vault.root, kept = state.pinboard && typeof state.pinboard === 'object' ? state.pinboard : {};
      const legacy = (name) => (Array.isArray(state[name]?.[root]) ? state[name][root] : []);
      const before = board.readBoard(kept[root], { legacyOwn: legacy('pins'), legacyGeneral: legacy('generalPins') });
      const result = fn(before);
      const after = board.readBoard(result.board);
      const wasLegacy = !kept[root] && (legacy('pins').length || legacy('generalPins').length);
      if (wasLegacy || JSON.stringify(after) !== JSON.stringify(board.readBoard(kept[root] ?? {}))) {
        const empty = !after.bookmarks && !after.own.length && !after.general.length && !after.generalName && !after.ownName;
        state.pinboard = { ...kept, [root]: after };
        if (empty) delete state.pinboard[root];
        for (const name of ['pins', 'generalPins']) if (state[name]?.[root]) { state[name] = { ...state[name] }; delete state[name][root]; }
        await saveState(state);
      }
      return { ...result, board: after };
    };
    queue = queue.then(run, run);
    return queue;
  };
  const same = (b) => ({ board: b });
  const local = (b) => ({ shared: false, name: b.generalName, pins: b.general.map((path) => ({ path, by: '', at: 0 })),
    canPin: true, canUnpin: true, canRename: true, blocked: '' });

  /**
   * The open vault's General Pins: `{shared, name, pins: [{path, by, at}], canPin, canUnpin, canRename, blocked}`.
   * A vault just shared brings the General Pins it had as a local vault into its index first.
   */
  async function general() {
    const state = shared && await shared.read();
    const { board: mine } = await change(same);
    if (!state) return local(mine);
    if (mine.general.length && state.canPin && !state.blocked) {
      // Oldest first, so they keep their order; one whose note has not reached the index yet waits.
      let now = state;
      const carried = [];
      for (const path of [...mine.general].reverse()) {
        try { now = await shared.set(path, true); carried.push(path); } catch { /* try again on the next read */ }
      }
      await change((b) => ({ board: { ...b, general: b.general.filter((p) => !carried.includes(p)) } }));
      return { ...now, shared: true };
    }
    return { ...state, shared: true };
  }

  /** The open vault's own pins (`own` and `ownName`, as pinboard.js keeps them) and General Pins. */
  ipcMain.handle('pins:board', async () => {
    const { board: mine } = await change(same);
    return { own: mine.own, ownName: mine.ownName, lastGroup: mine.lastGroup, general: await general() };
  });
  const bookmarks = async () => {
    const root = vault.root;
    const { board: before } = await change(same);
    if (vault.root !== root) throw new Error('The vault changed. Try again.');
    if (before.bookmarks) return { ...before, vaultRoot: root };
    // Read legacy shared pins without publishing any personal pins to the shared vault.
    const old = shared && await shared.read();
    if (vault.root !== root) throw new Error('The vault changed. Try again.');
    const result = await change(b => {
      if (vault.root !== root) throw new Error('The vault changed. Try again.');
      if (b.bookmarks) return same(b);
      const seen = new Set(board.ownPaths(b.own));
      const extra = [...b.general, ...(old?.pins || []).map(p => p.path)].filter(path => {
        if (seen.has(path)) return false; seen.add(path); return true;
      }).map(path => ({ path, title: '' }));
      // At the old folder limit, retain every bookmark at the top instead of losing a folder.
      let groups = 0;
      const count = list => list.forEach(n => { if (n.group) { groups++; count(n.items); } }); count(b.own);
      const own = extra.length && groups < 100 ? [...b.own, { group: require('node:crypto').randomBytes(6).toString('hex'), name: old?.name || b.generalName || '', open: true, items: extra }] : [...b.own, ...extra];
      return { board: { ...b, own, bookmarks: true } };
    });
    return { ...result.board, vaultRoot: root };
  };
  ipcMain.handle('pins:bookmarks', bookmarks);
  /** Own pinned paths, most recently pinned last, whatever group they are in. */
  ipcMain.handle('pins:list', async () => board.ownPaths((await change(same)).board.own).reverse());
  ipcMain.handle('pins:set', async (_e, relPath, on) => (await change((b) => board.edit(b, { op: 'pin', path: relPath, on: on === true }))).board.own);
  /** A change to one's own pins: `{op, …}` (pinboard.js `edit`). Returns `{own, ownName, lastGroup, made}`. */
  ipcMain.handle('pins:edit', async (_e, op) => {
    if (!op || typeof op !== 'object' || !EDITS.has(op.op)) throw new Error('Unknown pin change');
    const { board: after, made } = await change((b) => {
      if (op.vaultRoot !== undefined && op.vaultRoot !== vault.root) throw new Error('The vault changed. Try again.');
      return board.edit(b, op);
    });
    return { own: after.own, ownName: after.ownName, lastGroup: after.lastGroup, made: made || null };
  });

  ipcMain.handle('pins:general', () => general());
  const setGeneral = async (relPath, on) => {
    if (typeof relPath !== 'string' || !relPath) throw new Error('Choose a note');
    const state = shared && await shared.set(relPath, on === true);
    if (state) return { ...state, shared: true };
    return local((await change((b) => {
      const general = b.general.filter((p) => p !== relPath);
      if (on === true) {
        if (general.length >= board.MAX_PINS) throw new Error(`At most ${board.MAX_PINS} notes can be in General Pins`);
        general.unshift(relPath);
      }
      return { board: { ...b, general } };
    })).board);
  };
  ipcMain.handle('pins:setGeneral', (_e, relPath, on) => setGeneral(relPath, on));
  ipcMain.handle('pins:nameGeneral', async (_e, name) => {
    if (typeof name !== 'string' || name.length > 1000) throw new Error('Invalid name');
    const state = shared && await shared.rename(name);
    if (state) return { ...state, shared: true };
    return local((await change((b) => board.edit(b, { op: 'generalName', name }))).board);
  });

  return {
    general, bookmarks,
    setBookmark: async (path, on) => {
      const result = await change(b => board.edit(b, { op: 'pin', path, on }));
      const win = getWindow(); if (win && !win.isDestroyed()) win.webContents.send('pins:changed');
      return result.board;
    },
    /** For the app's own code (a plan's Overview note, say): the window is told, so the tree's
        General Pins show the change at once rather than at the next reload. */
    setGeneral: async (relPath, on) => {
      const result = await setGeneral(relPath, on);
      const win = getWindow(); if (win && !win.isDestroyed()) win.webContents.send('pins:changed');
      return result;
    },
    /** A note or folder renamed or moved: pins under it follow. */
    moved: (from, to) => change((b) => ({ board: board.follow(b, from, to) })),
    /** Gone to the Trash: pins of it, or under it, go too. */
    removed: (relPath) => change((b) => ({ board: board.drop(b, relPath) })),
  };
}

module.exports = { registerPins };
