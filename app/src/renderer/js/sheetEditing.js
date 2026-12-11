/*
 * Selecting and typing in the spreadsheet: the pointer and the keys, the cell editor and the
 * formula bar, as Excel does them.
 *
 *   click, drag, Shift-click      select           double-click, F2, Enter (mac)   edit what is there
 *   type                          replace the cell Enter / Tab (Shift: back)        keep and move
 *   arrows (⌘: to the data's edge, Shift: extend)  Escape                          put back
 *
 * While a formula is being written, clicking or dragging over cells writes their reference into it
 * (Excel's "point mode"), and a function's name offers to complete itself.
 */

import { el } from './pdfLib.js';
import { key, inputOf, typed, nameOf } from './sheetBook.js';
import { address, colName } from './sheetFormula.js';
import { NAMES } from './sheetFunctions.js';
import { toWidth } from './sheetGrid.js';
import { menu } from './contextMenu.js';
import { formatCombo } from './keys.js';

/** Characters after which a reference can be pointed into a formula. */
const POINTABLE = /[=(,+\-*/^&<>:;]\s*$/;

export function sheetEditing(ctx) {
  const g = ctx.grid;
  const editor = el('textarea', 'sheet-editor');
  editor.spellcheck = false;
  editor.rows = 1;
  editor.hidden = true;
  const suggest = el('div', 'sheet-suggest');
  suggest.hidden = true;
  g.layer.append(editor, suggest);

  let editing = null; // { r, c, typedIn (began by typing), point: { start, end } | null }
  let suggestions = [], picked = 0;

  const sel = () => g.sel;
  const norm = () => { const s = sel(); return { r1: Math.min(s.r, s.r2), r2: Math.max(s.r, s.r2), c1: Math.min(s.c, s.c2), c2: Math.max(s.c, s.c2) }; };
  function select(r, c, extend = false) {
    const s = sel();
    r = Math.max(0, r); c = Math.max(0, c);
    if (extend) { s.r2 = r; s.c2 = c; } else Object.assign(s, { r, c, r2: r, c2: c, whole: null });
    g.reveal(extend ? r : s.r, extend ? c : s.c);
    g.draw();
    ctx.follow();
  }

  // --- the editor ---------------------------------------------------------------------------------
  g.onDraw = () => {
    if (!editing) return;
    const m = g.mergeAt(editing.r, editing.c);
    const rect = m ? g.rect(m.r1, m.c1, m.r2, m.c2) : g.rect(editing.r, editing.c);
    Object.assign(editor.style, { left: `${rect.left}px`, top: `${rect.top}px`, minWidth: `${rect.width}px`, height: `${Math.max(rect.height, editor.scrollHeight)}px`, fontSize: `${13 * g.zoom}px` });
    const lines = editor.value.split('\n');
    editor.style.width = `${Math.max(rect.width, Math.min(480, Math.max(...lines.map((l) => l.length)) * 7.4 * g.zoom + 16))}px`;
    suggest.style.left = `${rect.left}px`;
    suggest.style.top = `${rect.top + rect.height + 2}px`;
  };

  function begin(initial, { typedIn = false, caret } = {}) {
    if (!ctx.writable) { ctx.setStatus('This spreadsheet is read-only here'); return; }
    const s = sel();
    editing = { r: s.r, c: s.c, typedIn, point: null };
    editor.value = initial ?? inputOf(ctx.book, ctx.sheet(), key(s.r, s.c));
    editor.hidden = false;
    g.onDraw();
    editor.focus();
    const at = caret ?? editor.value.length;
    editor.setSelectionRange(at, at);
    ctx.bar.formula(editor.value, true);
    complete();
  }
  function end() {
    editing = null;
    editor.hidden = true;
    suggest.hidden = true;
    ctx.bar.formula(null, false);
    g.scroller.focus({ preventScroll: true });
  }
  /** Keep what was typed: true if it was kept, false if the formula could not be read (the editor stays). */
  function commit() {
    if (!editing) return true;
    const sheet = ctx.sheet(), k = key(editing.r, editing.c);
    let cell;
    try { cell = typed(ctx.book, sheet.cells.get(k), editor.value); } catch (error) {
      ctx.setStatus(`That formula has a mistake: ${error.message}`);
      editor.focus();
      return false;
    }
    const before = sheet.cells.get(k) || null;
    const same = (before?.f ?? null) === (cell?.f ?? null) && (before?.v ?? null) === (cell?.v ?? null) && (before?.s || 0) === (cell?.s || 0);
    end();
    if (!same) ctx.change([[ctx.si, k, cell]]);
    return true;
  }
  ctx.editorValue = (text) => { if (editing) { editor.value = text; editing.point = null; g.onDraw(); complete(); } };
  ctx.beginFromBar = () => { if (!editing) begin(undefined); return editing; };
  ctx.commit = commit;
  ctx.cancel = () => { if (editing) end(); };
  ctx.isEditing = () => Boolean(editing);

  // --- completing function names --------------------------------------------------------------------
  function complete() {
    const before = editor.value.slice(0, editor.selectionStart);
    const m = editor.value.startsWith('=') ? /(?:^=|[(,+\-*/^&<>=:;\s])([A-Za-z][A-Za-z0-9.]*)$/.exec(before) : null;
    suggestions = m ? NAMES.filter((n) => n.startsWith(m[1].toUpperCase())).slice(0, 8) : [];
    if (suggestions.length === 1 && suggestions[0] === m[1].toUpperCase()) suggestions = [];
    picked = 0;
    suggest.hidden = !suggestions.length;
    suggest.replaceChildren(...suggestions.map((n, i) => {
      const item = el('div', `sheet-suggest-item${i === picked ? ' is-on' : ''}`, n);
      item.addEventListener('mousedown', (e) => { e.preventDefault(); accept(i); });
      return item;
    }));
  }
  function accept(i = picked) {
    const name = suggestions[i];
    const start = editor.selectionStart;
    const word = /[A-Za-z][A-Za-z0-9.]*$/.exec(editor.value.slice(0, start))[0];
    editor.setRangeText(`${name}(`, start - word.length, start, 'end');
    editing.point = null;
    complete();
    ctx.bar.formula(editor.value, true);
  }

  editor.addEventListener('input', () => { if (editing) editing.point = null; g.onDraw(); complete(); ctx.bar.formula(editor.value, true); });
  editor.addEventListener('keydown', (e) => {
    e.stopPropagation();
    const mod = e.metaKey || e.ctrlKey;
    if (!suggest.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      picked = (picked + (e.key === 'ArrowDown' ? 1 : suggestions.length - 1)) % suggestions.length;
      [...suggest.children].forEach((n, i) => n.classList.toggle('is-on', i === picked));
      return;
    }
    if (!suggest.hidden && e.key === 'Tab') { e.preventDefault(); accept(); return; }
    if (e.key === 'Escape') { e.preventDefault(); end(); return; }
    if (e.key === 'Enter' && e.altKey) { e.preventDefault(); editor.setRangeText('\n', editor.selectionStart, editor.selectionEnd, 'end'); g.onDraw(); return; }
    if (e.key === 'Enter' && mod) { e.preventDefault(); fillSelection(); return; }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      const { r, c } = editing;
      if (!commit()) return;
      if (e.key === 'Enter') select(r + (e.shiftKey ? -1 : 1), c); else select(r, c + (e.shiftKey ? -1 : 1));
      return;
    }
    // Begun by typing a value (not a formula): the arrows keep it and move, as in Excel.
    if (editing.typedIn && !editor.value.startsWith('=') && /^Arrow/.test(e.key) && !e.shiftKey) {
      e.preventDefault();
      const { r, c } = editing;
      if (!commit()) return;
      const [dr, dc] = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
      select(r + dr, c + dc);
    }
  });
  editor.addEventListener('blur', () => setTimeout(() => {
    if (editing && document.activeElement !== editor && !ctx.bar.hasFocus() && !pointing) commit();
  }, 0));

  /** ⌘Enter: what is typed goes into every cell of the selection. */
  function fillSelection() {
    const text = editor.value;
    const { r1, r2, c1, c2 } = norm();
    const sheet = ctx.sheet();
    const changes = [];
    try {
      for (let r = r1; r <= r2; r += 1) for (let c = c1; c <= c2; c += 1) {
        const k = key(r, c);
        // A formula moves with each cell, as if it had been typed into each.
        const t = text.startsWith('=') ? `=${ctx.shiftFormula(text.slice(1), r - editing.r, c - editing.c)}` : text;
        changes.push([ctx.si, k, typed(ctx.book, sheet.cells.get(k), t)]);
      }
    } catch (error) { ctx.setStatus(`That formula has a mistake: ${error.message}`); return; }
    end();
    ctx.change(changes);
  }

  // --- the pointer -------------------------------------------------------------------------------
  let pointing = false, dragging = false, resizing = null;
  function pointInto(r, c, r2 = r, c2 = c) {
    const ref = r === r2 && c === c2 ? address(r, c) : `${address(Math.min(r, r2), Math.min(c, c2))}:${address(Math.max(r, r2), Math.max(c, c2))}`;
    const p = editing.point || { start: editor.selectionStart, end: editor.selectionStart };
    editor.setRangeText(ref, p.start, p.end, 'end');
    editing.point = { start: p.start, end: p.start + ref.length, r, c };
    ctx.bar.formula(editor.value, true);
    g.onDraw();
  }

  g.scroller.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const hit = g.hit(e.clientX, e.clientY);
    // A column header's right edge resizes the column; double-clicking it fits the column to its contents.
    if (hit.r === -1 && hit.c >= 0) {
      const edge = g.headW + g.lefts[hit.c + 1] - g.scroller.scrollLeft;
      const near = Math.abs(hit.x - edge) <= 4 ? hit.c : Math.abs(hit.x - (edge - (g.lefts[hit.c + 1] - g.lefts[hit.c]))) <= 4 ? hit.c - 1 : -1;
      if (near >= 0 && ctx.writable) {
        e.preventDefault();
        if (e.detail === 2) { ctx.fitColumn(near); return; }
        resizing = { c: near, x: e.clientX, width: g.lefts[near + 1] - g.lefts[near], before: ctx.sheet().widths.get(near) };
        return;
      }
    }
    if (editing && editor.value.startsWith('=') && hit.r >= 0 && hit.c >= 0 && (editing.point || POINTABLE.test(editor.value.slice(0, editor.selectionStart)))) {
      e.preventDefault();
      pointing = true;
      pointInto(hit.r, hit.c);
      return;
    }
    if (editing && !commit()) return;
    e.preventDefault();
    g.scroller.focus({ preventScroll: true });
    if (hit.r === -1 && hit.c === -1) { Object.assign(sel(), { r: 0, c: 0, r2: g.rows - 1, c2: g.cols - 1, whole: 'all' }); g.draw(); ctx.follow(); return; }
    if (hit.r === -1) {
      Object.assign(sel(), e.shiftKey ? { c2: hit.c } : { r: 0, c: hit.c, c2: hit.c });
      Object.assign(sel(), { r2: g.rows - 1, whole: 'col' });
    } else if (hit.c === -1) {
      Object.assign(sel(), e.shiftKey ? { r2: hit.r } : { r: hit.r, c: 0, r2: hit.r });
      Object.assign(sel(), { c2: g.cols - 1, whole: 'row' });
    } else if (e.detail === 2) { select(hit.r, hit.c); begin(undefined); return; } else select(hit.r, hit.c, e.shiftKey);
    dragging = { whole: sel().whole };
    g.draw();
    ctx.follow();
  });
  addEventListener('mousemove', (e) => {
    if (resizing) {
      const px = Math.max(12, resizing.width + e.clientX - resizing.x) / g.zoom;
      ctx.sheet().widths.set(resizing.c, toWidth(px, g.digit));
      g.refresh();
      return;
    }
    if (!dragging && !pointing) return;
    const hit = g.hit(e.clientX, e.clientY);
    if (pointing) { if (hit.r >= 0 && hit.c >= 0) pointInto(editing.point.r, editing.point.c, hit.r, hit.c); return; }
    const s = sel();
    if (dragging.whole === 'col') { if (hit.c >= 0) s.c2 = hit.c; } else if (dragging.whole === 'row') { if (hit.r >= 0) s.r2 = hit.r; } else if (hit.r >= 0 && hit.c >= 0) { s.r2 = hit.r; s.c2 = hit.c; }
    g.draw();
    ctx.follow();
  });
  addEventListener('mouseup', () => {
    if (resizing) {
      const { c, before } = resizing;
      resizing = null;
      ctx.widthChanged(c, before);
    }
    if (pointing) { pointing = false; editor.focus(); }
    dragging = false;
  });

  // Right-click: what Excel's cell menu offers that this grid does, over the selection (or the cell clicked outside it).
  g.scroller.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const hit = g.hit(e.clientX, e.clientY);
    const { r1, r2, c1, c2 } = norm();
    if (hit.r >= 0 && hit.c >= 0 && (hit.r < r1 || hit.r > r2 || hit.c < c1 || hit.c > c2)) select(hit.r, hit.c);
    const n = norm();
    const rows = n.r2 - n.r1 + 1, cols = n.c2 - n.c1 + 1;
    const key = (combo) => formatCombo(combo, ctx.platform);
    const off = !ctx.writable;
    const plural = (k, word) => `${k > 1 ? `${k} ` : ''}${word}${k > 1 ? 's' : ''}`;
    menu(e.clientX, e.clientY, [
      { label: 'Cut', key: key('ctrl+x'), disabled: off, run: () => { g.scroller.focus(); document.execCommand('cut'); } },
      { label: 'Copy', key: key('ctrl+c'), run: () => { g.scroller.focus(); document.execCommand('copy'); } },
      '-',
      { label: `Insert ${plural(rows, 'row')} above`, disabled: off, run: () => ctx.insertRows(false) },
      { label: `Insert ${plural(rows, 'row')} below`, disabled: off, run: () => ctx.insertRows(true) },
      { label: `Insert ${plural(cols, 'column')} left`, disabled: off, run: () => ctx.insertCols(false) },
      { label: `Insert ${plural(cols, 'column')} right`, disabled: off, run: () => ctx.insertCols(true) },
      '-',
      { label: `Delete ${plural(rows, 'row')}`, disabled: off, run: () => ctx.deleteRows() },
      { label: `Delete ${plural(cols, 'column')}`, disabled: off, run: () => ctx.deleteCols() },
      { label: 'Clear contents', key: '⌫', disabled: off, run: () => ctx.clear() },
      '-',
      { label: 'Fit column width', disabled: off, run: () => { for (let c = n.c1; c <= Math.min(n.c2, n.c1 + 50); c += 1) ctx.fitColumn(c); } },
    ]);
  });

  // --- keys over the grid ------------------------------------------------------------------------------
  /** From (r, c) towards (dr, dc) to the edge of the data, as ⌘-arrow does. */
  function edge(r, c, dr, dc) {
    const sheet = ctx.sheet();
    const has = (rr, cc) => rr >= 0 && cc >= 0 && (sheet.cells.get(key(rr, cc))?.f != null || (sheet.cells.get(key(rr, cc))?.v ?? '') !== '');
    const limit = (rr, cc) => rr < 0 || cc < 0 || rr >= g.rows || cc >= g.cols;
    let rr = r + dr, cc = c + dc;
    if (has(r, c) && has(rr, cc)) { while (!limit(rr + dr, cc + dc) && has(rr + dr, cc + dc)) { rr += dr; cc += dc; } return [rr, cc]; }
    while (!limit(rr, cc) && !has(rr, cc)) { rr += dr; cc += dc; }
    return limit(rr, cc) ? [Math.max(0, Math.min(g.rows - 1, rr - dr)), Math.max(0, Math.min(g.cols - 1, cc - dc))] : [rr, cc];
  }
  g.scroller.addEventListener('keydown', (e) => {
    if (e.target !== g.scroller) return;
    const mod = e.metaKey || e.ctrlKey;
    const s = sel();
    const arrows = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (arrows[e.key]) {
      e.preventDefault();
      const [dr, dc] = arrows[e.key];
      const from = e.shiftKey ? [s.r2, s.c2] : [s.r, s.c];
      const [r, c] = mod ? edge(from[0], from[1], dr, dc) : [from[0] + dr, from[1] + dc];
      select(r, c, e.shiftKey);
      return;
    }
    if (e.key === 'PageDown' || e.key === 'PageUp') {
      e.preventDefault();
      const page = Math.max(1, Math.floor(g.scroller.clientHeight / g.rowH) - 1) * (e.key === 'PageDown' ? 1 : -1);
      g.scroller.scrollTop += page * g.rowH;
      select(s.r + page, s.c, e.shiftKey);
      return;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      if (e.key === 'Enter') select(s.r + (e.shiftKey ? -1 : 1), s.c); else select(s.r, s.c + (e.shiftKey ? -1 : 1));
      return;
    }
    if (e.key === 'F2') { e.preventDefault(); begin(undefined); return; }
    if ((e.key === 'Backspace' || e.key === 'Delete') && !mod) { e.preventDefault(); ctx.clear(); return; }
    if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); Object.assign(s, { r: 0, c: 0, r2: g.rows - 1, c2: g.cols - 1, whole: 'all' }); g.draw(); ctx.follow(); return; }
    if (ctx.shortcut(e)) { e.preventDefault(); return; }
    if (!mod && !e.altKey && e.key.length === 1) { e.preventDefault(); begin(e.key, { typedIn: true }); }
  });

  return {
    select, begin, norm,
    /** The selection as `A1:B4`, or `A1`. */
    label() {
      const { r1, r2, c1, c2 } = norm();
      const s = sel();
      if (s.whole === 'col') return c1 === c2 ? `${colName(c1)}:${colName(c1)}` : `${colName(c1)}:${colName(c2)}`;
      if (s.whole === 'row') return `${r1 + 1}:${r2 + 1}`;
      return r1 === r2 && c1 === c2 ? nameOf(ctx.book, ctx.si, key(r1, c1)) : `${address(r1, c1)}:${address(r2, c2)}`;
    },
  };
}
