/*
 * Integra's spreadsheet: an .xlsx or .csv opened in the centre pane, editable in place.
 *
 * Integra's own grid and formulas (sheetGrid.js, sheetCalc.js) over the file itself: an .xlsx keeps
 * every part Integra does not change byte for byte (sheetXlsxWrite.js), a CSV stays plain text.
 * Saves are automatic, over the version read only — a file changed elsewhere meanwhile is left
 * alone and these edits are kept beside it as a conflicted copy — and the first change keeps the
 * original for 30 days (documentFiles.js), for "Revert to original".
 *
 * Same shape as the PDF and Word readers: `{ root, open(path), close(), flush(), zoom(dir), followMove(), leaving(), path }`.
 */

import { el, nameOf, plain } from './pdfLib.js';
import { Parts } from './docxZip.js';
import { readWorkbook } from './sheetXlsx.js';
import { writeWorkbook } from './sheetXlsxWrite.js';
import { readCsv, writeCsv } from './sheetCsv.js';
import { shown } from './sheetBook.js';
import { shift } from './sheetFormula.js';
import { sheetGrid } from './sheetGrid.js';
import { sheetEditing } from './sheetEditing.js';
import { sheetCommands } from './sheetCommands.js';
import { sheetInsert } from './sheetInsert.js';
import { sheetBar, ZOOMS } from './sheetBar.js';
import { parseXml } from './officeXml.js';

export const SHEET = /\.(xlsx|csv)$/i;
const SAVE_MS = 1200;
const VIEW = (path) => `integra:sheet:view:${path}`;
const isCsv = (path) => /\.csv$/i.test(path || '');
const fileApi = (api, path) => (isCsv(path) ? api.csvFile : api.xlsxFile);

const xmlIo = { parseXml, serializeXml: (doc) => new XMLSerializer().serializeToString(doc) };

export function sheetReader(host, { api, setStatus = () => {} }) {
  const root = el('div', 'pdf-reader sheet-reader');
  const top = el('div', 'pdf-bar');
  const formulaRow = el('div', 'sheet-formula-row');
  const stage = el('div', 'sheet-stage');
  const foot = el('div', 'sheet-foot');
  const notice = el('div', 'pdf-notice');
  notice.hidden = true;
  root.append(top, formulaRow, stage, foot, notice);
  host.append(root);

  let file = null, saveTimer = 0, saving = Promise.resolve(), token = 0, version = 0, saved = 0;
  const ctx = {
    api, setStatus, root, path: null, writable: false, book: null, si: 0, platform: api.platform,
    sheet: () => ctx.book?.sheets[ctx.si] || null,
    shiftFormula: shift,
    shownText: (k) => shown(ctx.book, ctx.sheet(), k)?.text,
    changed() { version += 1; clearTimeout(saveTimer); saveTimer = setTimeout(save, SAVE_MS); },
    follow: () => ctx.bar.follow(),
    showSheet(i) {
      ctx.commit?.();
      ctx.si = Math.max(0, Math.min(i, ctx.book.sheets.length - 1));
      Object.assign(ctx.grid.sel, { r: 0, c: 0, r2: 0, c2: 0, whole: null });
      ctx.grid.scroller.scrollTo(0, 0);
      ctx.grid.refresh();
      ctx.bar.tabs();
      ctx.follow();
    },
  };
  ctx.grid = sheetGrid(stage, { getBook: () => ctx.book, getSheet: () => ctx.sheet() });
  ctx.editing = sheetEditing(ctx);
  sheetCommands(ctx);
  sheetInsert(ctx);
  ctx.bar = sheetBar(ctx, { top, formulaRow, foot });

  function say(text, { busy = false } = {}) {
    notice.replaceChildren(el('p', null, text));
    notice.classList.toggle('is-busy', busy);
    notice.hidden = false;
  }

  // --- permissions: the same authority as notes; every write is checked again in main ---------------
  function setWritable(on) { ctx.writable = Boolean(on); ctx.bar.setWritable(ctx.writable); ctx.bar.tabs(); }
  async function permissions() {
    if (!api.collab?.permissions) return setWritable(true);
    const path = ctx.path;
    let permission;
    try { permission = await api.collab.permissions(path); } catch { permission = { writable: false }; }
    if (path === ctx.path) setWritable(permission.writable !== false);
  }
  api.collab?.onChanged?.(() => { if (ctx.path) permissions(); });

  // --- saving ----------------------------------------------------------------------------------------
  function save() {
    clearTimeout(saveTimer);
    saving = saving.then(write, write);
    return saving;
  }
  async function write() {
    const book = ctx.book, path = ctx.path, at = version;
    if (!book || at === saved || !ctx.writable) return;
    let bytes;
    try { bytes = book.kind === 'csv' ? new TextEncoder().encode(writeCsv(book) || '\n') : writeWorkbook(book, xmlIo); } catch (error) { setStatus(`Couldn't save ${nameOf(path)} — ${plain(error)}`); return; }
    setStatus('Saving…');
    try {
      const files = fileApi(api, path);
      const result = await files.write(path, bytes, file);
      if (!result.ok) {
        const made = await files.create(path, bytes, nameOf(path).replace(/(\.\w+)$/, ' (conflicted copy)$1'));
        saved = at;
        setStatus(`${nameOf(path)} changed elsewhere — your edits were saved as ${nameOf(made)}`);
        if (ctx.book === book) await reopen();
        return;
      }
      file = { mtimeMs: result.mtimeMs, size: result.size };
      saved = at;
      setStatus('Saved');
    } catch (error) {
      setStatus(`Couldn't save ${nameOf(path)} — ${plain(error)}`);
    }
  }

  // --- opening and closing ---------------------------------------------------------------------------
  async function load(path, mine) {
    let read;
    try { read = await fileApi(api, path).read(path); } catch (error) { if (mine === token) say(`Can't open ${nameOf(path)} — ${plain(error)}`); return false; }
    if (mine !== token) return false;
    let book;
    try {
      book = isCsv(path)
        ? readCsv(new TextDecoder().decode(read.bytes), nameOf(path).replace(/\.csv$/i, ''))
        : readWorkbook(new Parts(read.bytes, { required: '[Content_Types].xml', kind: 'a spreadsheet' }), parseXml);
      book.recalc();
    } catch (error) { say(`Can't open ${nameOf(path)} — ${plain(error)}`); return false; }
    file = { mtimeMs: read.mtimeMs, size: read.size };
    ctx.book = book;
    version = saved = 0;
    ctx.resetHistory();
    await permissions();
    if (mine !== token) return false;
    notice.hidden = true;
    return true;
  }

  /** `page` (from a citation) is the sheet to show, counting from 1. */
  async function open(path, { page } = {}) {
    await close();
    const mine = ++token;
    ctx.path = path;
    ctx.bar.setName(path);
    say('Opening…', { busy: true });
    if (!(await load(path, mine))) return;
    let view = {};
    try { view = JSON.parse(localStorage.getItem(VIEW(path))) || {}; } catch { /* a convenience */ }
    ctx.grid.zoom = ZOOMS.includes(view.zoom) ? view.zoom : 1;
    ctx.bar.zoomed(ctx.grid.zoom);
    ctx.showSheet(Math.min(page ? page - 1 : view.sheet || 0, ctx.book.sheets.length - 1));
    if (view.r != null && !page) ctx.editing.select(view.r, view.c);
    ctx.grid.scroller.focus({ preventScroll: true });
  }

  async function reopen() {
    const si = ctx.si, sel = { ...ctx.grid.sel }, mine = ++token;
    if (!(await load(ctx.path, mine))) return;
    ctx.showSheet(Math.min(si, ctx.book.sheets.length - 1));
    ctx.editing.select(sel.r, sel.c);
  }

  function saveView() {
    if (!ctx.book || !ctx.path) return;
    try { localStorage.setItem(VIEW(ctx.path), JSON.stringify({ zoom: ctx.grid.zoom, sheet: ctx.si, r: ctx.grid.sel.r, c: ctx.grid.sel.c })); } catch { /* a convenience */ }
  }

  let closing = Promise.resolve();
  function close() {
    token += 1;
    closing = closing.then(closeNow, closeNow);
    return closing;
  }
  async function closeNow() {
    if (!ctx.book) return;
    ctx.commit();
    saveView();
    await save();
    ctx.book = null;
    ctx.grid.refresh();
  }

  async function revert() {
    if (!ctx.writable) return;
    await save();
    try { await fileApi(api, ctx.path).revert(ctx.path); await reopen(); setStatus('Reverted to the original'); } catch (error) { setStatus(`Couldn't revert — ${plain(error)}`); }
  }

  // A file changed by another app while Integra was in the background: shown as it now is.
  window.addEventListener('focus', async () => {
    const book = ctx.book;
    if (!book || version !== saved || !root.isConnected) return;
    const now = await fileApi(api, ctx.path).stat(ctx.path).catch(() => null);
    if (now && ctx.book === book && version === saved && (now.mtimeMs !== file.mtimeMs || now.size !== file.size)) await reopen();
  });

  root.addEventListener('keydown', (event) => {
    const mod = event.metaKey || event.ctrlKey;
    if (mod && !event.shiftKey && event.key.toLowerCase() === 'f') { event.preventDefault(); ctx.bar.find(); }
    else if (mod && event.key === '0') { event.preventDefault(); reader.setZoom(1); }
  });

  const reader = {
    root,
    get path() { return ctx.path; },
    get doc() { return ctx.book; },
    open, close, revert,
    flush: async () => { ctx.commit(); await save(); },
    setZoom(z) { ctx.grid.setZoom(z); ctx.bar.zoomed(z); saveView(); },
    /** ⌘+ / ⌘−. */
    zoom(direction) {
      if (!ctx.book) return false;
      const z = ctx.grid.zoom;
      const next = direction > 0 ? ZOOMS.find((x) => x > z + 0.001) : [...ZOOMS].reverse().find((x) => x < z - 0.001);
      if (next) reader.setZoom(next);
      return true;
    },
    followMove(from, to) {
      if (ctx.path !== from) return;
      try { const view = localStorage.getItem(VIEW(from)); if (view) localStorage.setItem(VIEW(to), view); } catch { /* a convenience */ }
      ctx.path = to;
      ctx.bar.setName(to);
    },
    leaving() { ctx.commit(); saveView(); },
  };
  ctx.reader = reader;
  root.sheet = ctx; // for the live benches, over CDP
  return reader;
}

