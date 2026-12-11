/*
 * The slide being edited, Canva's way: click to select (Shift adds), drag to move with smart guides
 * that snap to the slide's centre and edges and to the other elements, eight handles to resize
 * (a picture keeps its shape from a corner), a drag on empty slide to select several, double-click
 * (or Enter, or just typing) to write in a text box, which grows to fit what is written.
 *
 *   Delete  remove      arrows  nudge (⇧ ×10)      ⌘D  duplicate      ⌘C ⌘X ⌘V  copy, cut, paste
 *   ⌘A  select all      Esc     stop writing, then deselect          drop or paste a picture to add it
 *
 * Positions are in the slide's own 1280 × 720 pixels; the view is scaled to fit (`ctx.scale`).
 */

import { W, H, copyOf, textBox } from './deckModel.js';
import { slideNode, paintTextStyle } from './deckRender.js';
import { readParas } from './deckText.js';

const SNAP = 8;
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
import { el } from './dom.js';

export function deckCanvas(host, ctx) {
  const stage = el('div', 'deck-stage');
  stage.tabIndex = 0;
  stage.setAttribute('role', 'application');
  stage.setAttribute('aria-label', 'Slide');
  stage.dataset.ownsTab = '';
  const frame = el('div', 'deck-frame');
  const overlay = el('div', 'deck-overlay');
  stage.append(frame);
  host.append(stage);

  let slideEl = null, editing = null, clip = null;
  const selected = ctx.selected; // a Set of element ids, shared with the bar
  const byId = (id) => ctx.slide()?.elements.find((e) => e.id === id);
  const nodeOf = (id) => slideEl?.querySelector(`[data-id="${CSS.escape(id)}"]`);

  // --- drawing -----------------------------------------------------------------------------------
  function fit() {
    const pad = 32;
    const s = Math.max(0.1, Math.min((stage.clientWidth - pad * 2) / W, (stage.clientHeight - pad * 2) / H));
    ctx.scale = s;
    Object.assign(frame.style, { width: `${W * s}px`, height: `${H * s}px` });
    if (slideEl) slideEl.style.transform = `scale(${s})`;
    overlay.style.setProperty('--inv', String(1 / s));
  }
  function draw() {
    if (editing) return; // never under the text being written
    const slide = ctx.slide();
    if (!slide) { frame.replaceChildren(); return; }
    slideEl = slideNode(slide, ctx.deck, { placeholders: true });
    slideEl.classList.add('is-editing');
    for (const id of [...selected]) if (!byId(id)) selected.delete(id);
    frame.replaceChildren(slideEl);
    slideEl.append(overlay);
    fit();
    drawSelection();
  }
  function drawSelection() {
    overlay.replaceChildren();
    for (const id of selected) {
      const e = byId(id);
      if (!e) continue;
      const box = el('div', 'deck-box');
      Object.assign(box.style, { left: `${e.x}px`, top: `${e.y}px`, width: `${e.w}px`, height: `${e.h}px` });
      if (selected.size === 1 && editing?.id !== id) {
        for (const h of HANDLES) { const handle = el('div', `deck-handle is-${h}`); handle.dataset.handle = h; box.append(handle); }
      }
      overlay.append(box);
    }
    ctx.onSelection?.();
  }
  new ResizeObserver(fit).observe(stage);

  /** A pointer event's position in slide pixels. */
  const at = (event) => {
    const r = frame.getBoundingClientRect();
    return { x: (event.clientX - r.left) / ctx.scale, y: (event.clientY - r.top) / ctx.scale };
  };

  // --- smart guides ---------------------------------------------------------------------------------
  /** Snap a moving box `{x, y, w, h}` to the slide and the other elements; returns the offset and the lines. */
  function snap(box, others) {
    const xs = [0, W / 2, W], ys = [0, H / 2, H];
    for (const o of others) { xs.push(o.x, o.x + o.w / 2, o.x + o.w); ys.push(o.y, o.y + o.h / 2, o.y + o.h); }
    const best = (edges, lines) => {
      let hit = null;
      for (const e of edges) for (const l of lines) { const d = l - e; if (Math.abs(d) <= SNAP / ctx.scale && (!hit || Math.abs(d) < Math.abs(hit.d))) hit = { d, at: l }; }
      return hit;
    };
    const sx = best([box.x, box.x + box.w / 2, box.x + box.w], xs);
    const sy = best([box.y, box.y + box.h / 2, box.y + box.h], ys);
    return { dx: sx?.d || 0, dy: sy?.d || 0, gx: sx?.at, gy: sy?.at };
  }
  function guides(g) {
    for (const old of overlay.querySelectorAll('.deck-guide')) old.remove();
    if (g.gx != null) { const v = el('div', 'deck-guide is-v'); v.style.left = `${g.gx}px`; overlay.append(v); }
    if (g.gy != null) { const h = el('div', 'deck-guide is-h'); h.style.top = `${g.gy}px`; overlay.append(h); }
  }

  // --- pointer -----------------------------------------------------------------------------------------
  let drag = null;
  stage.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || !ctx.writable) return;
    const target = event.target;
    if (editing && nodeOf(editing.id)?.contains(target)) return; // placing the caret in the text being written
    if (editing) stopEditing();
    const handle = target.closest('.deck-handle');
    const node = target.closest('.deck-el');
    const p = at(event);
    stage.focus({ preventScroll: true });
    if (handle) {
      const e = byId([...selected][0]);
      drag = { kind: 'resize', handle: handle.dataset.handle, start: p, from: { ...e }, id: e.id, before: ctx.snapshot() };
    } else if (node) {
      const id = node.dataset.id;
      if (event.shiftKey) { if (selected.has(id)) selected.delete(id); else selected.add(id); } else if (!selected.has(id)) { selected.clear(); selected.add(id); }
      drawSelection();
      drag = { kind: 'move', start: p, from: [...selected].map((i) => ({ ...byId(i) })), before: ctx.snapshot(), moved: false };
    } else {
      if (!event.shiftKey) selected.clear();
      drawSelection();
      drag = { kind: 'marquee', start: p, base: new Set(selected) };
    }
    event.preventDefault();
  });
  addEventListener('mousemove', (event) => {
    if (!drag) return;
    const p = at(event);
    const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
    if (drag.kind === 'move') {
      if (!drag.moved && Math.hypot(dx, dy) * ctx.scale < 3) return;
      drag.moved = true;
      const ids = new Set(drag.from.map((e) => e.id));
      const box = bounds(drag.from.map((e) => ({ ...e, x: e.x + dx, y: e.y + dy })));
      const g = event.altKey ? {} : snap(box, ctx.slide().elements.filter((e) => !ids.has(e.id)));
      for (const f of drag.from) { const e = byId(f.id); e.x = Math.round(f.x + dx + (g.dx || 0)); e.y = Math.round(f.y + dy + (g.dy || 0)); place(e); }
      guides(g);
    } else if (drag.kind === 'resize') {
      const e = byId(drag.id), f = drag.from, h = drag.handle;
      let { x, y, w, h: hh } = f;
      if (h.includes('e')) w = Math.max(10, f.w + dx);
      if (h.includes('s')) hh = Math.max(10, f.h + dy);
      if (h.includes('w')) { w = Math.max(10, f.w - dx); x = f.x + f.w - w; }
      if (h.includes('n')) { hh = Math.max(10, f.h - dy); y = f.y + f.h - hh; }
      // A picture from a corner, or anything with Shift, keeps its proportions.
      if (h.length === 2 && (e.type === 'image' || event.shiftKey)) {
        const k = Math.max(w / f.w, hh / f.h);
        w = f.w * k; hh = f.h * k;
        if (h.includes('w')) x = f.x + f.w - w;
        if (h.includes('n')) y = f.y + f.h - hh;
      }
      Object.assign(e, { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(hh) });
      place(e);
    } else {
      const r = { x: Math.min(p.x, drag.start.x), y: Math.min(p.y, drag.start.y), w: Math.abs(dx), h: Math.abs(dy) };
      selected.clear();
      for (const id of drag.base) selected.add(id);
      for (const e of ctx.slide().elements) if (e.x < r.x + r.w && e.x + e.w > r.x && e.y < r.y + r.h && e.y + e.h > r.y) selected.add(e.id);
      drawSelection();
      const band = el('div', 'deck-marquee');
      Object.assign(band.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
      overlay.append(band);
    }
  });
  addEventListener('mouseup', () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if ((d.kind === 'move' && d.moved) || d.kind === 'resize') ctx.committed(d.before);
    else drawSelection();
  });
  /** One element moved or resized on screen without drawing the slide again. */
  function place(e) {
    const node = nodeOf(e.id);
    if (node) Object.assign(node.style, { left: `${e.x}px`, top: `${e.y}px`, width: `${e.w}px`, height: `${e.h}px` });
    if (e.type === 'shape' && e.shape === 'line') { draw(); return; }
    drawSelection();
  }
  const bounds = (list) => {
    const x = Math.min(...list.map((e) => e.x)), y = Math.min(...list.map((e) => e.y));
    return { x, y, w: Math.max(...list.map((e) => e.x + e.w)) - x, h: Math.max(...list.map((e) => e.y + e.h)) - y };
  };

  // --- writing in a text box ---------------------------------------------------------------------------
  stage.addEventListener('dblclick', (event) => {
    const node = event.target.closest('.deck-text');
    if (node && ctx.writable) startEditing(node.dataset.id, event);
  });
  function startEditing(id, event, typed) {
    const e = byId(id);
    if (!e || e.type !== 'text') return;
    selected.clear(); selected.add(id);
    const node = nodeOf(id);
    const body = node.querySelector('.deck-text-body');
    editing = { id, before: ctx.snapshot(), body };
    node.classList.remove('is-empty');
    node.classList.add('is-writing');
    body.contentEditable = 'true';
    body.focus();
    const range = event && document.caretRangeFromPoint?.(event.clientX, event.clientY);
    const s = getSelection();
    if (range && body.contains(range.startContainer)) { s.removeAllRanges(); s.addRange(range); } else { s.selectAllChildren(body); s.collapseToEnd(); }
    if (typed) document.execCommand('insertText', false, typed);
    body.addEventListener('input', grow);
    drawSelection();
  }
  /** The box grows to hold what is written, never shrinks under it (Canva's way). */
  function grow() {
    if (!editing) return;
    const e = byId(editing.id), node = nodeOf(editing.id);
    const need = Math.ceil(editing.body.scrollHeight);
    if (need > e.h) { e.h = need; node.style.height = `${need}px`; drawSelection(); }
  }
  function stopEditing() {
    if (!editing) return;
    const { id, before, body } = editing;
    const e = byId(id);
    if (e) e.paras = readParas(body);
    body.removeEventListener('input', grow);
    editing = null;
    ctx.committed(before);
  }
  ctx.isWriting = () => Boolean(editing);
  ctx.stopWriting = stopEditing;
  /**
   * A style change to the box being written (the ribbon's Centre, vertical position, bullets, text
   * style, size) reaches the page here: the slide is not redrawn under live text (`draw` refuses),
   * so the box's own style is repainted instead — the same painter drawing builds elements with,
   * structure and paragraphs untouched, the caret kept where it is.
   */
  function refreshEditing() {
    if (!editing) return;
    const node = nodeOf(editing.id), e = byId(editing.id);
    if (!node || e?.type !== 'text') return;
    paintTextStyle(node, e, ctx.deck);
    const body = node.querySelector('.deck-text-body');
    if (body) body.classList.toggle('is-bullets', Boolean(e.bullets));
  }
  /** B, I, U in the text being written act on its selection; elsewhere `false`. */
  ctx.writeCommand = (command, value) => { if (!editing) return false; editing.body.focus(); document.execCommand(command, false, value); return true; };
  stage.addEventListener('focusout', (event) => {
    if (editing && !stage.contains(event.relatedTarget) && !event.relatedTarget?.closest?.('.deck-bar, .ex-menu, .deck-pop')) stopEditing();
  });

  // --- keys ------------------------------------------------------------------------------------------------
  stage.addEventListener('keydown', (event) => {
    const mod = event.metaKey || event.ctrlKey;
    if (editing) {
      if (event.key === 'Escape') { event.preventDefault(); stopEditing(); stage.focus(); }
      else if (mod && ['b', 'i', 'u'].includes(event.key.toLowerCase())) { event.preventDefault(); ctx.writeCommand({ b: 'bold', i: 'italic', u: 'underline' }[event.key.toLowerCase()]); }
      event.stopPropagation();
      return;
    }
    if (!ctx.writable) return;
    const k = event.key;
    const ids = [...selected];
    const nudge = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[k];
    if (nudge && ids.length) {
      event.preventDefault();
      const n = event.shiftKey ? 10 : 1;
      ctx.change(() => { for (const id of ids) { const e = byId(id); e.x += nudge[0] * n; e.y += nudge[1] * n; } }, { merge: 'nudge' });
    } else if ((k === 'Backspace' || k === 'Delete') && ids.length) {
      event.preventDefault();
      ctx.change(() => { const s = ctx.slide(); s.elements = s.elements.filter((e) => !selected.has(e.id)); selected.clear(); });
    } else if (k === 'Escape') { selected.clear(); drawSelection(); }
    else if (k === 'Enter' && ids.length === 1 && byId(ids[0])?.type === 'text') { event.preventDefault(); startEditing(ids[0]); }
    else if (mod && k.toLowerCase() === 'a') { event.preventDefault(); for (const e of ctx.slide().elements) selected.add(e.id); drawSelection(); }
    else if (mod && k.toLowerCase() === 'd' && ids.length) { event.preventDefault(); duplicate(ids); }
    else if (!mod && !event.altKey && k.length === 1 && ids.length === 1 && byId(ids[0])?.type === 'text') { event.preventDefault(); startEditing(ids[0], null, k); }
    else return;
    event.stopPropagation();
  });
  function duplicate(ids, offset = 20) {
    ctx.change(() => {
      const s = ctx.slide();
      const copies = ids.map((id) => { const c = copyOf(byId(id)); c.x += offset; c.y += offset; return c; });
      s.elements.push(...copies);
      selected.clear();
      for (const c of copies) selected.add(c.id);
    });
  }

  // --- clipboard and dropped pictures -----------------------------------------------------------------------
  /** The selection to the clipboard: as elements for a paste here, as text for anywhere else. */
  function copyTo(data) {
    clip = [...selected].map((id) => JSON.parse(JSON.stringify(byId(id))));
    data.setData('text/plain', clip.map((e) => (e.paras ? e.paras.map((p) => p.runs.map((r) => r.text).join('')).join('\n') : '')).filter(Boolean).join('\n'));
    data.setData('application/x-integra-deck', '1');
  }
  stage.addEventListener('copy', (event) => { if (editing || !selected.size) return; event.preventDefault(); copyTo(event.clipboardData); });
  stage.addEventListener('cut', (event) => {
    if (editing || !selected.size || !ctx.writable) return;
    event.preventDefault();
    copyTo(event.clipboardData);
    ctx.change(() => { const s = ctx.slide(); s.elements = s.elements.filter((e) => !selected.has(e.id)); selected.clear(); });
  });
  stage.addEventListener('paste', async (event) => {
    if (editing || !ctx.writable) return;
    event.preventDefault();
    const file = [...event.clipboardData.files].find((f) => f.type.startsWith('image/'));
    if (file) { await ctx.addPicture(file); return; }
    if (clip && event.clipboardData.types.includes('application/x-integra-deck')) {
      ctx.change(() => { const copies = clip.map((e) => { const c = copyOf(e); c.x += 20; c.y += 20; return c; }); ctx.slide().elements.push(...copies); selected.clear(); for (const c of copies) selected.add(c.id); });
      return;
    }
    const text = event.clipboardData.getData('text/plain');
    if (text) ctx.change(() => { const box = textBox('body', 160, 160, 960, 120, { bullets: false, paras: text.split(/\r?\n/).map((t) => ({ runs: t ? [{ text: t }] : [] })) }); ctx.slide().elements.push(box); selected.clear(); selected.add(box.id); });
  });
  stage.addEventListener('dragover', (event) => { if ([...event.dataTransfer.types].includes('Files')) event.preventDefault(); });
  stage.addEventListener('drop', async (event) => {
    event.preventDefault();
    const p = at(event);
    for (const file of [...event.dataTransfer.files].filter((f) => f.type.startsWith('image/'))) await ctx.addPicture(file, p);
  });

  return { draw, drawSelection, fit, stage, startEditing, duplicate, refreshEditing };
}
