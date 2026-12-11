'use strict';
/*
 * Quick notes: short notes of your own beside a vault, in the assistant panel of a vault that is
 * not shared (where a shared vault has its Chat). Written in place with +, saved as you type, and
 * shown in the order you choose — dragged into place, or newest, oldest, recently edited, A–Z.
 *
 * Kept per vault in the app's own folder (Application Support/Integra/quick-notes/<vault>.json, sealed for an encrypted vault: vaultJson.js),
 * not in the vault: they are not part of its notes, its search or what the assistant reads.
 * One file per vault, written whole and durably (jsonFile.js), one change at a time.
 */
const crypto = require('node:crypto');
const { vaultJson } = require('./vaultJson');
const { capture, assertCurrent } = require('./vaultBoundary');
const { isAtlasFolder } = require('./atlas/format');

const SORTS = ['custom', 'newest', 'oldest', 'edited', 'title'];
const MAX_NOTES = 500;
const MAX_TEXT = 20000;
const ID = /^[0-9a-f]{16}$/;

const clean = (data) => {
  const notes = (Array.isArray(data?.notes) ? data.notes : []).filter((n) => n && ID.test(n.id) && typeof n.text === 'string'
    && Number.isFinite(n.created) && Number.isFinite(n.updated)).slice(0, MAX_NOTES);
  return { notes, sort: SORTS.includes(data?.sort) ? data.sort : 'custom' };
};

/** The order shown: `custom` is the stored order (which dragging sets); the rest are computed. */
function ordered({ notes, sort }) {
  const out = [...notes];
  if (sort === 'newest') out.sort((a, b) => b.created - a.created);
  else if (sort === 'oldest') out.sort((a, b) => a.created - b.created);
  else if (sort === 'edited') out.sort((a, b) => b.updated - a.updated);
  else if (sort === 'title') out.sort((a, b) => a.text.trim().localeCompare(b.text.trim(), undefined, { sensitivity: 'base', numeric: true }));
  return out;
}

class QuickNotes {
  constructor(base, vault) { Object.assign(this, { base, vault }); this.queue = Promise.resolve(); }

  /** `fn(data)` changes the open vault's notes, read and written whole, one change at a time. */
  #change(fn, owner = null) {
    const run = async () => {
      if (!this.vault.isOpen) throw new Error('Open a vault first');
      const scope = owner || capture(this.vault);
      assertCurrent(this.vault, scope);
      const kept = vaultJson({ vault: this.vault, base: this.base, dir: 'quick-notes', root: scope.root });
      const data = clean(await kept.read(() => ({}), (v) => Boolean(v) && typeof v === 'object'));
      assertCurrent(this.vault, scope);
      const result = fn(data);
      if (result !== false) await kept.write(data);
      return { notes: ordered(data), sort: data.sort };
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  list() { return this.#change(() => false); }

  /** A new note (no `id`), or a note's new text; returns the list and the note's id. */
  async save(id, text, location = null) {
    if (typeof text !== 'string' || text.length > MAX_TEXT) throw new Error(`A quick note can be at most ${MAX_TEXT.toLocaleString('en-US')} characters`);
    const owner = location == null ? null : capture(this.vault);
    let pin;
    if (location != null) {
      const { path, at } = location;
      if (id || !text.trim() || typeof path !== 'string' || !isAtlasFolder(path) || !Array.isArray(at) || at.length !== 2
        || !at.every(Number.isFinite) || Math.abs(at[0]) > 180 || Math.abs(at[1]) > 90) throw new Error('Invalid atlas pin');
      pin = { path: this.vault.checkPath(path), at };
    }
    let saved = id;
    const out = await this.#change((data) => {
      const now = Date.now(), note = id && data.notes.find((n) => n.id === id);
      if (note) { if (note.text === text) return false; note.text = text; note.updated = now; return true; }
      if (data.notes.length >= MAX_NOTES) throw new Error(`At most ${MAX_NOTES} quick notes`);
      saved = crypto.randomBytes(8).toString('hex');
      data.notes.unshift({ id: saved, text, created: now, updated: now, ...(pin ? { pin } : {}) });
      return true;
    }, owner);
    return { ...out, id: saved };
  }

  async remove(id) {
    return this.#change((data) => {
      const before = data.notes.length;
      data.notes = data.notes.filter((n) => n.id !== id);
      return data.notes.length !== before;
    });
  }

  /** Your own order (dragging): the ids as shown; the sort becomes `custom`. */
  async arrange(ids) {
    if (!Array.isArray(ids)) throw new Error('Invalid order');
    return this.#change((data) => {
      const rank = new Map(ids.filter((id) => typeof id === 'string').map((id, i) => [id, i]));
      data.notes.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
      data.sort = 'custom';
    });
  }

  /** A note renamed: wikilinks to `from` in every quick note now point at `to`. Labels and anchors stay. */
  async relink(from, to) {
    if (typeof from !== 'string' || typeof to !== 'string' || !from || !to || from === to) return { changed: 0 };
    const pattern = new RegExp(`(!?\\[\\[)${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[\\]|#])`, 'gi');
    let changed = 0;
    await this.#change((data) => {
      for (const note of data.notes) {
        const next = note.text.replace(pattern, (_m, open) => open + to);
        if (next !== note.text && next.length <= MAX_TEXT) { note.text = next; changed += 1; }
      }
      return changed > 0; // `updated` is left alone: a rename is not the person's edit
    });
    return { changed };
  }

  async sortBy(sort) {
    if (!SORTS.includes(sort)) throw new Error('Unknown order');
    return this.#change((data) => {
      if (data.sort === sort) return false;
      // Switching to your own order starts from the order shown, so nothing jumps.
      if (sort === 'custom') data.notes = ordered(data);
      data.sort = sort;
    });
  }
}

function registerQuickNotes({ ipcMain, base, vault }) {
  const notes = new QuickNotes(base, vault);
  ipcMain.handle('quickNotes:list', () => notes.list());
  ipcMain.handle('quickNotes:save', (_e, id, text, location) => notes.save(typeof id === 'string' ? id : null, text, location));
  ipcMain.handle('quickNotes:remove', (_e, id) => notes.remove(String(id)));
  ipcMain.handle('quickNotes:arrange', (_e, ids) => notes.arrange(ids));
  ipcMain.handle('quickNotes:relink', (_e, from, to) => notes.relink(from, to));
  ipcMain.handle('quickNotes:sort', (_e, sort) => notes.sortBy(String(sort)));
  return notes;
}

module.exports = { QuickNotes, registerQuickNotes, ordered, SORTS };
