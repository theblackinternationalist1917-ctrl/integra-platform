/*
 * Integra's presentation editor: a `.slides` file in the centre pane, made the way Google Slides and
 * Canva make one — slides down the left (deckStrip.js), the slide being edited in the middle with
 * its boxes, pictures and shapes moved and sized by hand (deckCanvas.js), the speaker's notes under
 * it, and the tools above (deckBar.js). ▶ plays it (deckPresent.js).
 *
 * The file is plain JSON (deckModel.js), saved automatically, over the version read only — a file
 * changed elsewhere meanwhile is kept and these edits saved beside it — with the original kept
 * 30 days for "Revert to original" (documentFiles.js). Pictures are stored in the vault's media
 * folder like a note's, and the file names them.
 *
 * Same shape as the other readers: `{ root, open(path), close(), flush(), zoom(), followMove(), leaving(), path }`.
 */

import { el, nameOf, plain } from './pdfLib.js';
import { clean, serialize, newSlide, textBox, newId, W, H } from './deckModel.js';
import { deckCanvas } from './deckCanvas.js';
import { deckStrip } from './deckStrip.js';
import { deckBar } from './deckBar.js';
import { presentDeck } from './deckPresent.js';

const SAVE_MS = 900;
const UNDO = 200;

export function deckReader(host, { api, setStatus = () => {} }) {
  const root = el('div', 'pdf-reader docx-reader deck-reader');
  const top = el('div', 'pdf-bar');
  const body = el('div', 'deck-body');
  const centre = el('div', 'deck-centre');
  const notes = el('textarea', 'deck-notes');
  notes.placeholder = 'Speaker notes';
  notes.setAttribute('aria-label', 'Speaker notes');
  const notice = el('div', 'pdf-notice');
  notice.hidden = true;
  root.append(top, body, notice);
  host.append(root);

  let file = null, saveTimer = 0, saving = Promise.resolve(), token = 0, version = 0, saved = 0, done = [], undone = [], lastMerge = null;
  const ctx = {
    api, setStatus, path: null, writable: false, deck: null, at: 0, selected: new Set(), scale: 1,
    slide: () => ctx.deck?.slides[ctx.at] || null,
    snapshot: () => JSON.stringify({ deck: ctx.deck, at: ctx.at }),
    /** A change to the deck, as one undo step; `merge` joins a run of the same small change (nudges, typing notes). */
    change(fn, { merge } = {}) {
      if (!ctx.deck || !ctx.writable) return;
      const before = ctx.snapshot();
      fn();
      record(before, merge);
      after();
    },
    /** A change already made on the deck (a drag, typing in a box): recorded from the state before it. */
    committed(before) { if (before !== ctx.snapshot()) { record(before); after(); } else after({ quiet: true }); },
    go(i) {
      if (!ctx.deck) return;
      ctx.stopWriting?.();
      ctx.at = Math.max(0, Math.min(ctx.deck.slides.length - 1, i));
      ctx.selected.clear();
      after({ quiet: true });
    },
    addSlide(layout) { ctx.change(() => { ctx.deck.slides.splice(ctx.at + 1, 0, newSlide(layout)); ctx.at += 1; }); },
    addText() { const box = textBox('body', 340, 300, 600, 90, { bullets: false }); ctx.change(() => { ctx.slide().elements.push(box); select(box.id); }); ctx.canvas.startEditing(box.id); },
    addShape(shape, radius) {
      const e = shape === 'line' ? { id: newId(), type: 'shape', shape, x: 440, y: 358, w: 400, h: 4, fill: null, stroke: null, radius: 0 }
        : { id: newId(), type: 'shape', shape, x: 490, y: 210, w: 300, h: 300, fill: null, stroke: null, radius };
      ctx.change(() => { ctx.slide().elements.push(e); select(e.id); });
    },
    async addPicture(blob, point) {
      if (!ctx.writable) return;
      try {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const bitmap = await createImageBitmap(new Blob([bytes], { type: blob.type }));
        const k = Math.min(1, 720 / bitmap.width, 480 / bitmap.height);
        const w = Math.round(bitmap.width * k), h = Math.round(bitmap.height * k);
        bitmap.close();
        const stored = await api.vault.storeMedia(bytes, blob.type || 'image/png', ctx.path);
        const x = point ? point.x - w / 2 : (W - w) / 2, y = point ? point.y - h / 2 : (H - h) / 2;
        const e = { id: newId(), type: 'image', src: stored.path, x: Math.round(x), y: Math.round(y), w, h };
        ctx.change(() => { ctx.slide().elements.push(e); select(e.id); });
      } catch (error) { setStatus(`Couldn't add that picture — ${plain(error)}`); }
    },
    async present(from) {
      if (!ctx.deck) return;
      ctx.stopWriting?.();
      const end = await presentDeck(ctx.deck, from ?? ctx.at);
      ctx.go(end);
      ctx.canvas.stage.focus();
    },
    undo: () => step(done, undone),
    redo: () => step(undone, done),
    onSelection: () => ctx.bar?.follow(),
  };
  const select = (id) => { ctx.selected.clear(); ctx.selected.add(id); };
  ctx.bar = deckBar(ctx, { top });
  ctx.strip = deckStrip(body, ctx);
  body.append(centre);
  ctx.canvas = deckCanvas(centre, ctx);
  centre.append(notes);
  // A narrow pane keeps the slide centred; its filmstrip opens over the canvas on demand.
  // Only crossing the breakpoint changes the default, so a manual toggle survives small resizes.
  let narrow = null, stripShown = true;
  function showStrip(on) {
    stripShown = on;
    if (!on && ctx.strip.strip.contains(document.activeElement)) ctx.canvas.stage.focus({ preventScroll: true });
    ctx.strip.strip.hidden = !on;
    ctx.bar.sidebarShown(on);
    if (on) ctx.strip.strip.querySelector('.is-on')?.scrollIntoView({ block: 'nearest' });
  }
  ctx.toggleStrip = () => showStrip(!stripShown);
  new ResizeObserver(([entry]) => {
    const next = entry.contentRect.width < 720;
    if (next === narrow) return;
    narrow = next;
    root.classList.toggle('is-narrow-strip', narrow);
    showStrip(!narrow);
  }).observe(root);
  ctx.bar.sidebarShown(stripShown);
  ctx.strip.strip.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    showStrip(false);
  });
  notes.addEventListener('input', () => { if (ctx.slide()) ctx.change(() => { ctx.slide().notes = notes.value; }, { merge: `notes:${ctx.at}` }); });
  notes.addEventListener('keydown', (event) => event.stopPropagation());

  function record(before, merge) {
    if (!(merge && merge === lastMerge && done.length)) done.push(before);
    if (done.length > UNDO) done.shift();
    undone = [];
    lastMerge = merge || null;
  }
  function step(from, to) {
    const state = from.pop();
    if (!state) return;
    ctx.stopWriting?.();
    to.push(ctx.snapshot());
    const { deck, at } = JSON.parse(state);
    ctx.deck = deck;
    ctx.at = Math.min(at, deck.slides.length - 1);
    ctx.selected.clear();
    lastMerge = null;
    after();
  }
  function after({ quiet = false } = {}) {
    ctx.canvas.draw();
    ctx.strip.draw();
    ctx.bar.follow();
    if (document.activeElement !== notes) notes.value = ctx.slide()?.notes || '';
    notes.readOnly = !ctx.writable;
    if (!quiet) { version += 1; clearTimeout(saveTimer); saveTimer = setTimeout(save, SAVE_MS); }
  }

  function say(text, { busy = false } = {}) {
    notice.replaceChildren(el('p', null, text));
    notice.classList.toggle('is-busy', busy);
    notice.hidden = false;
  }

  // --- permissions, saving ---------------------------------------------------------------------------
  async function permissions() {
    let permission = { writable: true };
    if (api.collab?.permissions) { try { permission = await api.collab.permissions(ctx.path); } catch { permission = { writable: false }; } }
    ctx.writable = permission.writable !== false;
    ctx.bar.setWritable(ctx.writable);
  }
  function save() { clearTimeout(saveTimer); saving = saving.then(write, write); return saving; }
  async function write() {
    const deck = ctx.deck, path = ctx.path, at = version;
    if (!deck || at === saved || !ctx.writable) return;
    const bytes = new TextEncoder().encode(serialize(deck));
    setStatus('Saving…');
    try {
      const result = await api.slidesFile.write(path, bytes, file);
      if (!result.ok) {
        const made = await api.slidesFile.create(path, bytes, nameOf(path).replace(/\.slides$/i, ' (conflicted copy).slides'));
        saved = at;
        setStatus(`${nameOf(path)} changed elsewhere — your edits were saved as ${nameOf(made)}`);
        await reopen();
        return;
      }
      file = { mtimeMs: result.mtimeMs, size: result.size };
      saved = at;
      setStatus('Saved');
    } catch (error) { setStatus(`Couldn't save ${nameOf(path)} — ${plain(error)}`); }
  }

  // --- opening and closing -----------------------------------------------------------------------------
  async function load(path, mine) {
    let read;
    try { read = await api.slidesFile.read(path); } catch (error) { if (mine === token) say(`Can't open ${nameOf(path)} — ${plain(error)}`); return false; }
    if (mine !== token) return false;
    try { ctx.deck = clean(JSON.parse(new TextDecoder().decode(read.bytes))); } catch (error) { say(`Can't open ${nameOf(path)} — ${plain(error)}`); return false; }
    file = { mtimeMs: read.mtimeMs, size: read.size };
    version = saved = 0;
    done = []; undone = []; lastMerge = null;
    await permissions();
    notice.hidden = true;
    return mine === token;
  }
  async function open(path, { page } = {}) {
    await close();
    const mine = ++token;
    ctx.path = path;
    ctx.bar.setName(path);
    say('Opening…', { busy: true });
    if (!(await load(path, mine))) return;
    ctx.at = page ? Math.min(page - 1, ctx.deck.slides.length - 1) : 0;
    ctx.selected.clear();
    after({ quiet: true });
    ctx.canvas.stage.focus({ preventScroll: true });
  }
  async function reopen() { const at = ctx.at, mine = ++token; if (await load(ctx.path, mine)) { ctx.at = Math.min(at, ctx.deck.slides.length - 1); after({ quiet: true }); } }
  let closing = Promise.resolve();
  function close() { token += 1; closing = closing.then(closeNow, closeNow); return closing; }
  async function closeNow() {
    if (!ctx.deck) return;
    ctx.stopWriting?.();
    await save();
    ctx.deck = null;
    ctx.canvas.draw();
    ctx.strip.draw();
  }
  async function revert() {
    if (!ctx.writable) return;
    await save();
    try { await api.slidesFile.revert(ctx.path); await reopen(); setStatus('Reverted to the original'); } catch (error) { setStatus(`Couldn't revert — ${plain(error)}`); }
  }
  window.addEventListener('focus', async () => {
    if (!ctx.deck || version !== saved || !root.isConnected) return;
    const now = await api.slidesFile.stat(ctx.path).catch(() => null);
    if (now && version === saved && (now.mtimeMs !== file.mtimeMs || now.size !== file.size)) await reopen();
  });
  root.addEventListener('keydown', (event) => {
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === 'z' && !ctx.isWriting?.() && event.target !== notes) { event.preventDefault(); if (event.shiftKey) ctx.redo(); else ctx.undo(); }
    else if (mod && event.shiftKey && event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); ctx.present(); }
  });

  const reader = {
    root,
    get path() { return ctx.path; },
    get doc() { return ctx.deck; },
    open, close, revert,
    flush: async () => { ctx.stopWriting?.(); await save(); },
    zoom: () => false,
    present: () => ctx.present(),
    followMove(from, to) { if (ctx.path === from) { ctx.path = to; ctx.bar.setName(to); } },
    leaving() { ctx.stopWriting?.(); },
  };
  ctx.reader = reader;
  root.deck = ctx; // for the live benches, over CDP
  return reader;
}
