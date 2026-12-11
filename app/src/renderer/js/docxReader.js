/*
 * Integra's Word reader and editor: a .docx opened in the centre pane, as pages, editable in place.
 *
 * docx-preview draws the pages (docxView.js), the file's own XML is what is edited
 * (docxModel.js, docxEditing.js), and saving writes the file back with only word/document.xml
 * changed — every picture, style, comment, header and setting goes back byte for byte. Saves
 * are automatic, over the version read only: a file changed elsewhere meanwhile is left alone
 * and these edits are kept beside it as a conflicted copy. The first change keeps the original
 * for 30 days (documentFiles.js), for "Revert to original".
 *
 * Same shape as the PDF reader: `{ root, open(path), close(), flush(), zoom(dir), followMove(), leaving(), path }`.
 */

import { el, nameOf, plain, isOpenableUrl } from './pdfLib.js';
import { Parts } from './docxZip.js';
import { readStyles, serialize } from './docxModel.js';
import { draw } from './docxView.js';
import { docxEditing } from './docxEditing.js';
import { docxBar, ZOOMS } from './docxBar.js';
import { parseXml } from './officeXml.js';

const VIEW = (path) => `integra:docx:view:${path}`;
const readView = (path) => { try { return JSON.parse(localStorage.getItem(VIEW(path))) || {}; } catch { return {}; } };
const SAVE_MS = 1200;
const stem = (path) => nameOf(path).replace(/\.docx$/i, '');

export function docxReader(host, { api, setStatus = () => {} }) {
  const root = el('div', 'pdf-reader docx-reader');
  const bar = el('div', 'pdf-bar');
  const stage = el('div', 'pdf-stage');
  const scroll = el('div', 'pdf-scroll');
  const surface = el('div', 'docx-surface');
  // For the app's shortcuts this is somewhere being typed into (keys.js), like a note.
  surface.setAttribute('role', 'textbox');
  surface.setAttribute('aria-multiline', 'true');
  surface.dataset.ownsTab = ''; // Shift-Tab outdents a list item here (keys.js)
  const notice = el('div', 'pdf-notice');
  notice.hidden = true;
  scroll.append(surface);
  stage.append(scroll, notice);
  root.append(bar, stage);
  host.append(root);

  const shadow = surface.attachShadow({ mode: 'open' });
  const sheet = el('link');
  sheet.rel = 'stylesheet';
  sheet.href = new URL('../css/docxPage.css', import.meta.url).href;
  const page = el('div', 'docx-page');
  page.spellcheck = true;
  shadow.append(sheet, page);

  let state = null, token = 0, zoomValue = 'fit', saveTimer = 0, saving = Promise.resolve(), drawing = Promise.resolve();
  const ctx = {
    api, setStatus, root, bar, stage, shadow, page, path: null, writable: false,
    get state() { return state; },
    serialize: () => serialize(state.doc, state.source),
    replaceXml(xml) { state.doc = parseXml(xml); },
    changed() {
      state.version += 1;
      state.dirty = true;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, SAVE_MS);
      ui?.count();
    },
    // `busy` from an edit's change to the XML until the page shows it: typing meanwhile is held (docxEditing.js).
    busy: false,
    redraw: (sel) => (drawing = drawing.then(() => redraw(sel), () => redraw(sel))),
  };
  ctx.editing = docxEditing(ctx);
  const ui = docxBar(ctx);

  function say(text, { busy = false } = {}) {
    notice.replaceChildren(el('p', null, text));
    notice.classList.toggle('is-busy', busy);
    notice.hidden = false;
  }

  /** Draw the document again, keeping the place; drawn again if it changed while drawing. */
  async function redraw(sel) {
    const s = state;
    if (!s) return;
    const top = scroll.scrollTop;
    let version;
    do {
      version = s.version;
      const { paras, xml } = await draw(page, s);
      if (s !== state) return;
      s.paras = paras;
      s.xml = xml;
    } while (version !== s.version);
    page.contentEditable = String(ctx.writable);
    applyZoom();
    scroll.scrollTop = top;
    ctx.editing.restore(sel);
    ui.find.refresh();
    ui.follow();
    ui.count();
  }

  // --- zoom ----------------------------------------------------------------------------------------
  function pageWidth() {
    const width = page.querySelector('section.docx')?.style.width || '';
    const n = parseFloat(width);
    return n ? (width.endsWith('pt') ? n * 4 / 3 : n) : 816;
  }
  const currentZoom = () => (zoomValue === 'fit' ? Math.min(1.25, Math.max(0.4, (scroll.clientWidth - 48) / pageWidth())) : zoomValue);
  function applyZoom() { page.style.zoom = String(currentZoom()); ui.zoomed(zoomValue); }
  function setZoom(value) { zoomValue = value; applyZoom(); saveView(); }
  new ResizeObserver(() => { if (state && zoomValue === 'fit') applyZoom(); }).observe(scroll);

  function saveView() {
    if (!state || !ctx.path) return;
    try { localStorage.setItem(VIEW(ctx.path), JSON.stringify({ zoom: zoomValue, top: scroll.scrollHeight ? scroll.scrollTop / scroll.scrollHeight : 0 })); } catch { /* a convenience */ }
  }

  // --- permissions: the same authority as notes; every write is checked again in main ---------------
  function setWritable(on) {
    ctx.writable = Boolean(on);
    page.contentEditable = String(ctx.writable && Boolean(state));
    ui.setWritable(ctx.writable);
  }
  async function permissions() {
    if (!api.collab?.permissions) return setWritable(true);
    const path = ctx.path;
    let permission;
    try { permission = await api.collab.permissions(path); } catch { permission = { writable: false, reason: 'Cannot verify shared-vault permissions' }; }
    if (path !== ctx.path) return;
    root.dataset.permission = permission.reason || '';
    setWritable(permission.writable !== false);
  }
  api.collab?.onChanged?.(() => { if (ctx.path) permissions(); });

  // --- saving ----------------------------------------------------------------------------------------
  function save() {
    clearTimeout(saveTimer);
    saving = saving.then(write, write);
    return saving;
  }
  async function write() {
    const s = state;
    if (!s?.dirty || !ctx.writable) return;
    ctx.editing.flush();
    const version = s.version, path = ctx.path;
    s.parts.set('word/document.xml', serialize(s.doc, s.source));
    const bytes = s.parts.zip();
    setStatus('Saving…');
    try {
      const result = await api.docxFile.write(path, bytes, s.file);
      if (!result.ok) {
        const made = await api.docxFile.create(path, bytes, `${stem(path)} (conflicted copy).docx`);
        s.dirty = false;
        setStatus(`${nameOf(path)} changed elsewhere — your edits were saved as ${nameOf(made)}`);
        if (state === s) await reopen();
        return;
      }
      s.file = { mtimeMs: result.mtimeMs, size: result.size };
      if (s.version === version) s.dirty = false;
      setStatus('Saved');
    } catch (error) {
      setStatus(`Couldn't save ${nameOf(path)} — ${plain(error)}`);
    }
  }

  // --- opening and closing ---------------------------------------------------------------------------
  async function load(path, mine) {
    let file;
    try { file = await api.docxFile.read(path); } catch (error) { if (mine === token) say(`Can't open ${nameOf(path)} — ${plain(error)}`); return; }
    if (mine !== token) return;
    let next;
    try {
      const parts = new Parts(file.bytes);
      const source = parts.text('word/document.xml');
      const styles = readStyles(parts.has('word/styles.xml') ? parseXml(parts.text('word/styles.xml')) : null);
      next = { parts, source, doc: parseXml(source), styles, file: { mtimeMs: file.mtimeMs, size: file.size }, paras: new Map(), xml: [], version: 0, dirty: false };
    } catch (error) { say(`Can't open ${nameOf(path)} — ${plain(error)}`); return; }
    state = next;
    ui.loaded(state.styles);
    await permissions();
    if (mine !== token) return;
    try { await ctx.redraw(null); } catch (error) { state = null; say(`Can't show ${nameOf(path)} — ${plain(error)}`); return; }
    notice.hidden = true;
    return true;
  }

  async function open(path) {
    await close();
    const mine = ++token;
    ctx.path = path;
    ui.setName(path);
    say('Opening…', { busy: true });
    const view = readView(path);
    zoomValue = view.zoom === 'fit' || ZOOMS.includes(view.zoom) ? view.zoom : 'fit';
    if (!(await load(path, mine))) return;
    scroll.scrollTop = (view.top || 0) * scroll.scrollHeight;
    ctx.editing.reset();
    page.focus({ preventScroll: true });
  }

  /** The file from disk again (changed elsewhere, or reverted), keeping the place. */
  async function reopen() {
    const top = scroll.scrollTop, mine = ++token;
    state = null;
    if (await load(ctx.path, mine)) { scroll.scrollTop = top; ctx.editing.reset(); }
  }

  let closing = Promise.resolve();
  function close() {
    token += 1;
    closing = closing.then(closeNow, closeNow);
    return closing;
  }
  async function closeNow() {
    if (!state) return;
    saveView();
    await save();
    await drawing;
    state = null;
    page.replaceChildren();
    page.contentEditable = 'false';
    ui.find.close();
  }

  async function revert() {
    if (!ctx.writable) return;
    await save();
    try { await api.docxFile.revert(ctx.path); await reopen(); setStatus('Reverted to the original'); } catch (error) { setStatus(`Couldn't revert — ${plain(error)}`); }
  }

  // A file changed by another app while Integra was in the background: shown as it now is.
  window.addEventListener('focus', async () => {
    const s = state;
    if (!s || s.dirty || !root.isConnected) return;
    const now = await api.docxFile.stat(ctx.path).catch(() => null);
    if (now && state === s && !s.dirty && (now.mtimeMs !== s.file.mtimeMs || now.size !== s.file.size)) await reopen();
  });

  // Links: ⌘-click follows one while editing, a click when read-only; only the web and mail leave the app.
  page.addEventListener('click', (event) => {
    const link = event.target.closest?.('a[href]');
    if (!link) return;
    event.preventDefault();
    if (ctx.writable && !(event.metaKey || event.ctrlKey)) return;
    const href = link.getAttribute('href');
    if (href.startsWith('#')) shadow.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView({ block: 'start' });
    else if (isOpenableUrl(href)) window.open(href, '_blank', 'noopener');
    else setStatus('Only web and mail links open from a document');
  });

  let following = 0;
  document.addEventListener('selectionchange', () => {
    if (!state || !root.isConnected) return;
    cancelAnimationFrame(following);
    following = requestAnimationFrame(() => ui.follow());
  });

  root.addEventListener('keydown', (event) => {
    const mod = event.metaKey || event.ctrlKey;
    if (mod && !event.shiftKey && event.key.toLowerCase() === 'f') { event.preventDefault(); ui.find.open(); }
    else if (mod && event.key === '0') { event.preventDefault(); setZoom('fit'); }
  });

  const reader = {
    root,
    get path() { return ctx.path; },
    get doc() { return state?.doc || null; },
    open,
    close,
    revert,
    flush: async () => { await save(); },
    setZoom,
    /** ⌘+ / ⌘−. */
    zoom(direction) {
      if (!state) return false;
      const z = currentZoom();
      const next = direction > 0 ? ZOOMS.find((x) => x > z + 0.001) : [...ZOOMS].reverse().find((x) => x < z - 0.001);
      if (next) setZoom(next);
      return true;
    },
    followMove(from, to) {
      if (ctx.path !== from) return;
      try { const view = localStorage.getItem(VIEW(from)); if (view) localStorage.setItem(VIEW(to), view); } catch { /* a convenience */ }
      ctx.path = to;
      ui.setName(to);
    },
    leaving() { saveView(); ctx.editing.flush(); },
  };
  ctx.reader = reader;
  root.docx = ctx; // for the live benches, over CDP
  return reader;
}
