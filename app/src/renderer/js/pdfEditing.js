/*
 * Marking up a PDF, and changing its pages.
 *
 * The tools are PDF.js's annotation editors: highlight (over text, or freehand where a page is
 * a scan with no text), text boxes, drawing and pictures. Marks are real PDF annotations, saved
 * into the file a moment after each change — as notes are — so Preview, Acrobat and every other
 * reader show them. The first save keeps the original (pdfFiles.js in main); "Revert to
 * original" puts it back.
 *
 * Pages can be moved, deleted, or saved out as a new PDF. Each change to the pages is written
 * at once and can be undone from the bar that appears under the toolbar.
 */

import { el, nameOf, plain } from './pdfLib.js';
import { fingerprint } from './pdfSync.js';
import { iconButton } from './pdfBar.js';
import { menu } from './contextMenu.js';

const SAVE_DELAY = 1000;
const UNDO_MS = 15000;
const TOOLS = [
  ['select', 'NONE', 'Read and select — V', 'v'],
  ['highlight', 'HIGHLIGHT', 'Highlight — H (drag over text, or freehand on a scanned page)', 'h'],
  ['text', 'FREETEXT', 'Add text — T', 't'],
  ['draw', 'INK', 'Draw — D', 'd'],
  ['image', 'STAMP', 'Add a picture', null],
];
// Colours per tool, each with the PDF.js parameter it sets.
const COLOURS = {
  highlight: { param: 'HIGHLIGHT_COLOR', list: [['#FFE27A', 'Yellow'], ['#A8E6B0', 'Green'], ['#A7D0F5', 'Blue'], ['#F5B3CE', 'Pink'], ['#F59A8F', 'Red']] },
  text: { param: 'FREETEXT_COLOR', list: [['#1d1d1f', 'Black'], ['#c8102e', 'Crimson'], ['#2f5fb3', 'Blue'], ['#2e7d4f', 'Green']] },
  draw: { param: 'INK_COLOR', list: [['#1d1d1f', 'Black'], ['#c8102e', 'Crimson'], ['#2f5fb3', 'Blue'], ['#2e7d4f', 'Green']] },
};
const WIDTHS = [[1, 'Fine'], [3, 'Medium'], [6, 'Bold']];
const SHARE_MAX = 200 * 1024 * 1024; // the largest file a shared vault carries (collab/paths.js)
const pref = (key, fallback) => { try { return localStorage.getItem(`integra:pdf:${key}`) ?? fallback; } catch { return fallback; } };
const keep = (key, value) => { try { localStorage.setItem(`integra:pdf:${key}`, String(value)); } catch { /* convenience */ } };
const stem = (path) => nameOf(path).replace(/\.pdf$/i, '');

export function pdfEditing(ctx) {
  const { api, setStatus, scroll, stage } = ctx;
  const type = (name) => ctx.lib.AnnotationEditorType[TOOLS.find((t) => t[0] === name)[1]];
  const param = (key) => ctx.lib.AnnotationEditorParamsType[key];

  // --- the tools, in the bar's middle --------------------------------------------------------------
  const buttons = new Map();
  const group = el('div', 'pdf-toolgroup');
  for (const [name, , label] of TOOLS) {
    const b = iconButton(name, label, () => setMode(name === mode && name !== 'select' ? 'select' : name), 'pdf-tool');
    b.setAttribute('aria-pressed', 'false');
    buttons.set(name, b);
    group.append(b);
  }
  const swatches = el('div', 'pdf-swatches');
  ctx.ui.tools.append(group, swatches);

  let mode = 'select';
  function paintTools() {
    for (const [name, b] of buttons) { b.classList.toggle('is-on', name === mode); b.setAttribute('aria-pressed', String(name === mode)); b.disabled = name !== 'select' && ctx.writable === false; }
    const colours = COLOURS[mode];
    swatches.replaceChildren();
    swatches.hidden = !colours || ctx.writable === false;
    if (!colours) return;
    const current = pref(`colour:${mode}`, colours.list[0][0]);
    for (const [hex, label] of colours.list) {
      const dot = el('button', `pdf-swatch${hex === current ? ' is-on' : ''}`);
      dot.type = 'button';
      dot.title = label;
      dot.setAttribute('aria-label', label);
      dot.style.setProperty('--swatch', hex);
      dot.addEventListener('click', () => { keep(`colour:${mode}`, hex); send(colours.param, hex); paintTools(); });
      swatches.append(dot);
    }
    if (mode === 'draw') {
      const width = Number(pref('width', 3));
      for (const [w, label] of WIDTHS) {
        const b = el('button', `pdf-width${w === width ? ' is-on' : ''}`);
        b.type = 'button';
        b.title = `${label} line`;
        b.setAttribute('aria-label', `${label} line`);
        b.style.setProperty('--w', `${w + 1}px`);
        b.addEventListener('click', () => { keep('width', w); send('INK_THICKNESS', w); paintTools(); });
        swatches.append(b);
      }
    }
  }
  const send = (key, value) => ctx.eventBus.dispatch('switchannotationeditorparams', { source: ctx.reader, type: param(key), value });

  async function setMode(name) {
    if (!ctx.doc || ctx.viewer.annotationEditorMode === ctx.lib.AnnotationEditorType.DISABLE || (ctx.writable === false && name !== 'select')) return;
    mode = name;
    paintTools();
    ctx.viewer.annotationEditorMode = { mode: type(name) };
    // The remembered colour and width become the defaults for new marks.
    if (COLOURS[name]) send(COLOURS[name].param, pref(`colour:${name}`, COLOURS[name].list[0][0]));
    if (name === 'draw') send('INK_THICKNESS', Number(pref('width', 3)));
    // A picture is chosen straight away: PDF.js opens the file picker for a new picture.
    if (name === 'image') setTimeout(() => send('CREATE', undefined), 0);
  }

  let wired = false;
  function wire() {
    if (wired) return;
    wired = true;
    // PDF.js changes mode itself too (the floating Highlight button over a text selection).
    ctx.eventBus.on('annotationeditormodechanged', ({ mode: changed }) => {
      if (ctx.writable === false && changed !== type('select')) { setMode('select'); return; }
      const tool = TOOLS.find((t) => ctx.lib.AnnotationEditorType[t[1]] === changed);
      if (tool && tool[0] !== mode) { mode = tool[0]; paintTools(); }
    });
  }

  scroll.addEventListener('keydown', (event) => {
    if (!ctx.doc || event.metaKey || event.ctrlKey || event.altKey || event.target.isContentEditable || /INPUT|TEXTAREA/.test(event.target.tagName)) return;
    const tool = TOOLS.find((t) => t[3] === event.key.toLowerCase());
    if (tool) { event.preventDefault(); setMode(tool[0]); }
    else if (event.key === 'Escape' && mode !== 'select' && !scroll.querySelector('.selectedEditor')) setMode('select');
  });

  // --- saving: a moment after each change, into the file ---------------------------------------------
  let savedHash = '';
  let timer = null;
  let saving = Promise.resolve();
  let hasOriginal = false;
  let shared = false;
  let ownChanges = false; // this computer changed the file since the document was loaded (pdfSync.js asks)
  const changed = () => { if (!ctx.doc || ctx.writable === false) return; clearTimeout(timer); timer = setTimeout(save, SAVE_DELAY); };
  for (const name of ['pointerup', 'keyup', 'input', 'drop', 'paste', 'change', 'focusout']) scroll.addEventListener(name, changed);

  // Two kinds of mark are not part of the PDF until PDF.js commits them: a text box being typed
  // (until it loses focus) and the pen's strokes (until its drawing session ends, which otherwise
  // waits for another tool). A save never interrupts typing or a stroke in progress; it ends the
  // pen's session once the pen is up, and closing, changing pages or ⌘S commits everything.
  const typing = () => scroll.querySelector('.freeTextEditor .internal[contenteditable="true"]');
  const manager = () => ctx.viewer?._layerProperties?.annotationEditorUIManager;
  let pressed = false;
  scroll.addEventListener('pointerdown', () => { pressed = true; }, true);
  for (const name of ['pointerup', 'pointercancel']) addEventListener(name, () => { pressed = false; }, true);
  function commitAll() {
    typing()?.blur();
    manager()?.commitOrRemove();
    manager()?.currentLayer?.endDrawingSession(false);
  }
  async function commitTyping() {
    commitAll();
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  function save() {
    clearTimeout(timer);
    timer = null;
    saving = saving.then(write, write);
    return saving;
  }

  async function write() {
    const doc = ctx.doc;
    if (!doc || ctx.writable === false) return;
    if (pressed || typing()) { changed(); return; }
    manager()?.currentLayer?.endDrawingSession(false);
    // The ended session's stroke reaches the document a moment later; hashing before it would save
    // the stroke without recording it as saved, and save it all again on the next change.
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (doc !== ctx.doc || ctx.writable === false) return;
    const hash = doc.annotationStorage.serializable.hash;
    if (hash === savedHash) return;
    setStatus('Saving…');
    try {
      const bytes = await doc.saveDocument();
      const saved = await fingerprint(bytes);
      const result = await api.pdfFile.write(ctx.path, bytes, ctx.file);
      if (!result.ok) {
        // Changed on disk since it was read (a member's version, another app): pdfSync.js keeps
        // these marks as a conflicted copy and shows the newer file. Left unsaved until then.
        setStatus('');
        setTimeout(() => ctx.sync?.check(), 0);
        return;
      }
      ctx.file = { mtimeMs: result.mtimeMs, size: result.size };
      ctx.base = saved;
      hasOriginal = true;
      ownChanges = true;
      savedHash = hash;
      setStatus(shared && result.size > SHARE_MAX ? 'Saved — at over 200 MB this PDF no longer syncs to the shared vault' : 'Saved');
    } catch (error) {
      setStatus(`Couldn't save the marks — ${plain(error)}`);
    }
  }

  // --- pages ---------------------------------------------------------------------------------------
  /** PDF.js's page mapping for `order` (old page numbers, in their new order). */
  function mapping(order) {
    const at = new Map(order.map((page, i) => [page, i]));
    const kept = [...order].sort((a, b) => a - b);
    return [{ document: null, includePages: kept.map((p) => p - 1), pageIndices: kept.map((p) => at.get(p)) }];
  }

  let busy = false;
  async function rewrite(order, done) {
    if (busy || !ctx.doc || ctx.writable === false) return;
    busy = true;
    try {
      await flush();
      if (ctx.writable === false) return;
      const before = await api.pdfFile.read(ctx.path);
      if (before.mtimeMs !== ctx.file.mtimeMs || before.size !== ctx.file.size) {
        setStatus('This PDF changed elsewhere — showing the newer version; change its pages there');
        setTimeout(() => ctx.sync?.check(), 0);
        return;
      }
      const bytes = await ctx.doc.extractPages(mapping(order));
      const result = await api.pdfFile.write(ctx.path, bytes, ctx.file);
      if (!result.ok) { setStatus('This PDF changed elsewhere — showing the newer version; change its pages there'); setTimeout(() => ctx.sync?.check(), 0); return; }
      hasOriginal = true;
      await ctx.reader.reload(bytes, { mtimeMs: result.mtimeMs, size: result.size });
      ownChanges = true;
      offerUndo(done, before);
    } catch (error) {
      setStatus(`Couldn't change the pages — ${plain(error)}`);
    } finally { busy = false; }
  }

  const undoBar = el('div', 'pdf-undo');
  undoBar.hidden = true;
  stage.append(undoBar);
  let undoTimer = null;
  function offerUndo(text, before) {
    const undo = el('button', 'pdf-undo-btn', 'Undo');
    undo.type = 'button';
    undo.addEventListener('click', async () => {
      if (ctx.writable === false) return;
      undoBar.hidden = true;
      const result = await api.pdfFile.write(ctx.path, before.bytes, ctx.file).catch((error) => ({ error }));
      if (!result.ok) { setStatus(`Couldn't undo — ${result.error ? plain(result.error) : 'the PDF changed on disk'}`); return; }
      await ctx.reader.reload(before.bytes, { mtimeMs: result.mtimeMs, size: result.size });
      setStatus('Undone');
    });
    const dismiss = el('button', 'pdf-undo-x', '×');
    dismiss.type = 'button';
    dismiss.setAttribute('aria-label', 'Dismiss');
    dismiss.addEventListener('click', () => { undoBar.hidden = true; });
    undoBar.replaceChildren(el('span', null, text), undo, dismiss);
    undoBar.hidden = false;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => { undoBar.hidden = true; }, UNDO_MS);
  }

  const span = (pages) => {
    const runs = [];
    for (const p of pages) { const last = runs.at(-1); if (last && p === last[1] + 1) last[1] = p; else runs.push([p, p]); }
    const text = runs.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(', ');
    return `${pages.length === 1 ? 'page' : 'pages'} ${text}`;
  };
  const all = () => Array.from({ length: ctx.doc.numPages }, (_, i) => i + 1);

  async function flush() {
    if (ctx.writable === false) { clearTimeout(timer); timer = null; return; }
    await commitTyping();
    if (timer) await save();
    else if (ctx.doc && ctx.doc.annotationStorage.serializable.hash !== savedHash) await save();
    await saving;
  }

  async function revert() {
    if (ctx.writable === false) return;
    await flush();
    try {
      const done = await api.pdfFile.revert(ctx.path);
      hasOriginal = false;
      const file = await api.pdfFile.read(ctx.path);
      await ctx.reader.reload(file.bytes, { mtimeMs: done.mtimeMs, size: done.size });
      setStatus('Reverted to the original');
    } catch (error) { setStatus(`Couldn't revert — ${plain(error)}`); }
  }

  return {
    setWritable(on) {
      ctx.writable = Boolean(on);
      if (!on) { clearTimeout(timer); timer = null; mode = 'select'; undoBar.hidden = true; }
      paintTools();
      if (!on && ctx.doc && ctx.viewer.annotationEditorMode !== ctx.lib.AnnotationEditorType.DISABLE) ctx.viewer.annotationEditorMode = { mode: type('select') };
    },
    async load(doc) {
      wire();
      mode = 'select';
      paintTools();
      savedHash = doc.annotationStorage.serializable.hash;
      ownChanges = false; // before any await: a page change sets it again straight after its reload
      doc.annotationStorage.onSetModified = changed;
      hasOriginal = Boolean(await api.pdfFile.original(ctx.path).catch(() => null));
      shared = Boolean((await api.collab?.state().catch(() => null))?.vault);
    },
    flush,
    /** Commit a text box or pen strokes in progress now, before the reader leaves the page. */
    commit: commitAll,
    /** For pdfSync.js: whether this computer has marks or changes in the open document, and whether any are unsaved. */
    /** A stroke or a text box in progress: pdfSync.js never reloads underneath it. */
    active: () => pressed || Boolean(typing()),
    unsaved: () => Boolean(ctx.doc) && ctx.doc.annotationStorage.serializable.hash !== savedHash,
    marked() { return ownChanges || this.unsaved(); },
    /** For pdfSync.js: wait for any save or page change, then run `fn` with nothing else writing. */
    async exclusive(fn) {
      if (busy) return;
      busy = true;
      clearTimeout(timer);
      timer = null;
      try { await saving; await fn(); } finally { busy = false; }
    },
    movePages(pages, before) {
      const moving = new Set(pages);
      const rest = all().filter((p) => !moving.has(p));
      const at = rest.filter((p) => p < before).length;
      const order = [...rest.slice(0, at), ...pages, ...rest.slice(at)];
      if (order.every((p, i) => p === i + 1)) return;
      return rewrite(order, `Moved ${span(pages)}`);
    },
    deletePages(pages) {
      const gone = new Set(pages);
      const order = all().filter((p) => !gone.has(p));
      if (!order.length) return;
      return rewrite(order, `Deleted ${span(pages)}`);
    },
    async extractPages(pages) {
      if (ctx.writable === false) return;
      try {
        await flush();
        const bytes = await ctx.doc.extractPages([{ document: null, includePages: pages.map((p) => p - 1) }]);
        const made = await api.pdfFile.create(ctx.path, bytes, `${stem(ctx.path)} (${span(pages)}).pdf`);
        setStatus(`Saved ${span(pages)} as “${nameOf(made)}”`);
      } catch (error) { setStatus(`Couldn't save the pages — ${plain(error)}`); }
    },
    menuEntries(x, y) {
      return [{
        label: 'Revert to original…',
        disabled: !hasOriginal || ctx.writable === false,
        run: () => menu(x, y, [{
          label: shared ? 'Remove every mark and page change since this computer first changed it — for everyone in the shared vault'
            : 'Remove every mark and page change since Integra first changed this PDF',
          danger: true, run: revert,
        }, { label: 'Cancel', run: () => {} }]),
      }];
    },
  };
}
