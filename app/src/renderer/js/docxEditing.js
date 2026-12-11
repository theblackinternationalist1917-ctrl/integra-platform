/*
 * Editing a Word document on its page.
 *
 * Typing inside one paragraph is left to the browser, and the paragraph's new text is then
 * written into the XML as the smallest change (a common start and end, one replacement), into
 * the runs it was typed in. Everything that changes the shape of the document — Enter, joining
 * paragraphs, a deletion across them, a paste, bold, a style, undo — is done on the XML instead
 * (docxModel.js) and the page drawn again, so the page never shows a structure the file lacks.
 *
 * Undo keeps whole copies of the document's XML: simple, exact, and small beside a document's
 * pictures. Typing is one undo step per burst.
 */

import { layout, paragraphs, replaceText, insertInline, splitParagraph, deleteAcross, setMark, setStyle, styleOf, MARKS } from './docxModel.js';
import { domUnits, offsetOf, pointAt } from './docxView.js';
import { wordAt, listOf, setList, indent } from './docxFormat.js';

// The browser may make these itself, inside one paragraph.
const NATIVE = new Set(['insertText', 'insertReplacementText', 'insertCompositionText', 'deleteContentBackward', 'deleteContentForward',
  'deleteWordBackward', 'deleteWordForward', 'deleteSoftLineBackward', 'deleteSoftLineForward', 'deleteHardLineBackward',
  'deleteHardLineForward', 'deleteByCut', 'deleteContent']);
const FORMAT = { formatBold: 'bold', formatItalic: 'italic', formatUnderline: 'underline', formatStrikeThrough: 'strike' };
const UNDO_BYTES = 64 * 1024 * 1024;
const BURST_MS = 1500;

/**
 * `ctx`: `{ shadow, page, state, redraw(sel), changed(), setStatus, writable }`, where `state`
 * holds `{ doc, paras (ix → drawn p), xml (ix → XML p), styles }` for the drawing on screen.
 */
export function docxEditing(ctx) {
  const { page } = ctx;
  const sel = () => ctx.shadow.getSelection?.() || document.getSelection();
  const editable = (node) => {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    const p = el?.closest?.('p[data-ix]');
    return p && ctx.state.paras.get(Number(p.dataset.ix)) === p ? p : null;
  };

  /** The selection as `{ a, b }`, each `{ ix, at }`, in document order; null if it is not in editable text. */
  function selection() {
    const s = sel();
    if (!s?.rangeCount) return null;
    const range = s.getRangeAt(0);
    const pa = editable(range.startContainer), pb = editable(range.endContainer);
    if (!pa || !pb) return null;
    const a = { ix: Number(pa.dataset.ix), at: offsetOf(pa, range.startContainer, range.startOffset) };
    const b = { ix: Number(pb.dataset.ix), at: offsetOf(pb, range.endContainer, range.endOffset) };
    return { a, b, collapsed: a.ix === b.ix && a.at === b.at };
  }

  /** Put the selection back, from units (after a drawing). */
  function restore(want) {
    if (!want) return;
    const pa = ctx.state.paras.get(want.a.ix), pb = ctx.state.paras.get(want.b.ix);
    if (!pa || !pb) return;
    const start = pointAt(pa, want.a.at), end = pointAt(pb, want.b.at);
    page.focus({ preventScroll: true });
    sel().setBaseAndExtent(start.node, start.offset, end.node, end.offset);
  }

  // --- undo ---------------------------------------------------------------------------------------
  let undo = [], redo = [], bursting = false, burstTimer = 0;
  const snapshot = () => ({ xml: ctx.serialize(), sel: selection() });
  function remember() {
    undo.push(snapshot());
    redo = [];
    let bytes = undo.reduce((n, s) => n + s.xml.length * 2, 0);
    while (bytes > UNDO_BYTES && undo.length > 1) bytes -= undo.shift().xml.length * 2;
  }
  const endBurst = () => { bursting = false; clearTimeout(burstTimer); };
  async function step(from, to) {
    if (ctx.busy) return;
    syncAll();
    endBurst();
    const state = from.pop();
    if (!state) return;
    to.push(snapshot());
    ctx.replaceXml(state.xml);
    await settle(state.sel);
  }

  /** Show the changed XML; then whatever was typed while it was being drawn. */
  let held = '';
  async function settle(sel) {
    ctx.busy = true;
    try { await ctx.redraw(sel); } finally { ctx.busy = false; }
    ctx.changed();
    if (held) { const text = held; held = ''; const s = selection(); if (s) await typeOver(s, text); }
  }

  // --- typing, synced into the XML ---------------------------------------------------------------
  const pending = new Set();
  function sync(ix) {
    const p = ctx.state.paras.get(ix), model = ctx.state.xml[ix];
    if (!p || !model) return;
    if (!p.isConnected) { ctx.setStatus('That edit could not be placed in the document, so it was not kept'); ctx.redraw(selection()); return; }
    const now = domUnits(p).text, was = layout(model).text;
    if (now === was) return;
    let start = 0;
    while (start < now.length && start < was.length && now[start] === was[start]) start += 1;
    let end = 0;
    while (end < now.length - start && end < was.length - start && now[now.length - 1 - end] === was[was.length - 1 - end]) end += 1;
    replaceText(model, start, was.length - end, now.slice(start, now.length - end));
    if (layout(model).text !== now) { ctx.setStatus('That edit could not be placed in the document, so it was not kept'); ctx.redraw(selection()); return; }
    ctx.changed();
    // The first letters of an empty paragraph are drawn again in the run they went into: its font, its size.
    if (!was) settle(selection());
  }
  function syncAll() { for (const ix of pending) sync(ix); pending.clear(); }

  // --- edits on the XML --------------------------------------------------------------------------
  const P = (ix) => ctx.state.xml[ix];
  const lengthOf = (ix) => layout(P(ix)).text.length;
  const ixOf = (p) => paragraphs(ctx.state.doc).indexOf(p);

  /** Run `fn` on the XML as one undo step; it returns where the caret goes (`{ p, at }`) or the selection to keep. */
  async function edit(fn) {
    if (ctx.busy) return false;
    syncAll();
    endBurst();
    remember();
    const after = fn();
    if (after === false) { undo.pop(); return false; }
    const to = after?.p ? { a: { ix: ixOf(after.p), at: after.at }, b: { ix: ixOf(after.p), at: after.at } } : after;
    await settle(to);
    return true;
  }

  /** Delete what is selected; returns the caret `{ p, at }`, or false if it spans what cannot be joined. */
  function cutSelection(s) {
    const p = P(s.a.ix);
    if (s.collapsed) return { p, at: s.a.at };
    return deleteAcross(p, s.a.at, P(s.b.ix), s.b.at) ? { p, at: s.a.at } : false;
  }
  const refused = () => { ctx.setStatus('A selection across a table or a section break is changed in Word, not here'); return false; };

  function typeOver(s, text) {
    return edit(() => {
      const at = cutSelection(s);
      if (!at) return refused();
      const lines = text.replace(/\r\n?/g, '\n').split('\n');
      let p = at.p, offset = at.at;
      lines.forEach((line, i) => {
        if (i) { p = splitParagraph(p, offset, ctx.state.styles.next); offset = 0; }
        const parts = line.split('\t');
        parts.forEach((part, j) => {
          if (j) { insertInline(p, offset, 'tab'); offset += 1; }
          replaceText(p, offset, offset, part);
          offset += part.length;
        });
      });
      return { p, at: offset };
    });
  }

  function inline(s, name) {
    return edit(() => { const at = cutSelection(s); if (!at) return refused(); insertInline(at.p, at.at, name); return { p: at.p, at: at.at + 1 }; });
  }

  function join(s, forward) {
    const ix = s.a.ix;
    const p = P(ix);
    let other = forward ? p.nextSibling : p.previousSibling;
    while (other && other.nodeType !== 1) other = forward ? other.nextSibling : other.previousSibling;
    const oix = other ? ixOf(other) : -1;
    if (oix < 0 || !ctx.state.paras.has(oix)) return true; // a table, a picture paragraph, the start: nothing to join
    return edit(() => {
      const [first, second] = forward ? [p, other] : [other, p];
      const at = layout(first).text.length;
      return deleteAcross(first, at, second, 0) ? { p: first, at } : false;
    });
  }

  /** The paragraphs a selection covers, each with its own range of units. */
  function spans(s) {
    const out = [];
    for (let ix = s.a.ix; ix <= s.b.ix; ix += 1) {
      if (!ctx.state.paras.has(ix)) continue;
      out.push({ p: P(ix), from: ix === s.a.ix ? s.a.at : 0, to: ix === s.b.ix ? s.b.at : lengthOf(ix) });
    }
    return out;
  }

  /** Whether the start of the selection already has `mark`, as drawn. */
  function marked(mark) {
    const node = sel()?.getRangeAt(0)?.startContainer;
    let el = node?.nodeType === 1 ? node.childNodes[sel().getRangeAt(0).startOffset] || node : node?.parentElement;
    if (el?.nodeType !== 1) el = el?.parentElement;
    if (!el) return false;
    const css = getComputedStyle(el);
    if (mark === 'bold') return Number(css.fontWeight) >= 600;
    if (mark === 'italic') return css.fontStyle === 'italic';
    for (let n = el; n && n.localName !== 'p'; n = n.parentElement) {
      if (getComputedStyle(n).textDecorationLine.includes(mark === 'underline' ? 'underline' : 'line-through')) return true;
    }
    return false;
  }

  async function toggle(mark) {
    if (!ctx.writable) return;
    const s = selection();
    if (!s) { ctx.setStatus('Select some text first'); return; }
    const on = !marked(mark);
    // Nothing selected: the word the caret is in, as Word does.
    const word = s.collapsed ? wordAt(P(s.a.ix), s.a.at) : null;
    if (s.collapsed && !word) { ctx.setStatus('Select some text, or put the cursor in a word'); return; }
    await edit(() => { for (const x of word ? [{ p: P(s.a.ix), from: word[0], to: word[1] }] : spans(s)) setMark(x.p, x.from, x.to, mark, on); return s; });
  }

  // --- the browser's input, sorted -----------------------------------------------------------------
  page.addEventListener('beforeinput', (event) => {
    const type = event.inputType;
    if (!ctx.writable) { event.preventDefault(); return; }
    // The page is about to be replaced: what is typed now goes in once it is.
    if (ctx.busy) { event.preventDefault(); if (type === 'insertText' && event.data) held += event.data; return; }
    const s = selection();
    if (type === 'historyUndo' || type === 'historyRedo') { event.preventDefault(); step(type === 'historyUndo' ? undo : redo, type === 'historyUndo' ? redo : undo); return; }
    if (!s) { event.preventDefault(); ctx.setStatus('This part of the document is shown, not edited, in Integra — open it in Word to change it'); return; }
    const one = s.a.ix === s.b.ix;
    const backward = /Backward$/.test(type), forward = /Forward$/.test(type);
    if (NATIVE.has(type) && one && !(s.collapsed && backward && s.a.at === 0) && !(s.collapsed && forward && s.a.at === lengthOf(s.a.ix))) {
      if (!bursting) { syncAll(); remember(); bursting = true; }
      clearTimeout(burstTimer);
      burstTimer = setTimeout(endBurst, BURST_MS);
      pending.add(s.a.ix);
      return;
    }
    if (type === 'insertCompositionText') { pending.add(s.a.ix); return; } // cannot be refused; resynced as it ends
    event.preventDefault();
    if (FORMAT[type]) toggle(FORMAT[type]);
    // Lists as in Word: Enter on an empty item ends the list; Backspace at an item's start takes its bullet off first.
    else if (type === 'insertParagraph' && s.collapsed && listOf(P(s.a.ix)) && !lengthOf(s.a.ix)) edit(() => { setList(P(s.a.ix), null); return s; });
    else if (backward && s.collapsed && s.a.at === 0 && listOf(P(s.a.ix))) edit(() => { setList(P(s.a.ix), null); return s; });
    else if (type === 'insertParagraph') edit(() => { const at = cutSelection(s); if (!at) return refused(); return { p: splitParagraph(at.p, at.at, ctx.state.styles.next), at: 0 }; });
    else if (type === 'insertLineBreak') inline(s, 'br');
    else if (type === 'insertText' || type === 'insertReplacementText') typeOver(s, event.data ?? event.dataTransfer?.getData('text/plain') ?? '');
    else if (type === 'insertFromPaste') typeOver(s, event.dataTransfer?.getData('text/plain') || '');
    else if (s.collapsed && (backward || forward)) join(s, forward);
    else if (backward || forward || type === 'deleteByCut' || type === 'deleteContent') edit(() => cutSelection(s) || refused());
  });
  page.addEventListener('input', () => syncAll());
  page.addEventListener('compositionend', () => setTimeout(syncAll, 0));
  // A drag would move text the browser's way; pictures and text are moved by cut and paste instead.
  page.addEventListener('dragstart', (event) => event.preventDefault());
  page.addEventListener('drop', (event) => event.preventDefault());
  page.addEventListener('mousedown', endBurst);

  page.addEventListener('keydown', (event) => {
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (event.key === 'Tab' && !mod && !event.altKey) {
      event.preventDefault();
      const s = selection();
      // In a list item, Tab and Shift-Tab change its level; elsewhere Tab is a tab.
      if (s && ctx.writable && listOf(P(s.a.ix)) && (event.shiftKey || s.a.at === 0)) edit(() => { for (const x of spans(s)) indent(x.p, event.shiftKey ? -1 : 1); return s; });
      else if (s && ctx.writable && !event.shiftKey) inline(s, 'tab');
    } else if (mod && !event.altKey && key === 'z') {
      event.preventDefault();
      if (ctx.writable) step(event.shiftKey ? redo : undo, event.shiftKey ? undo : redo);
    } else if (mod && !event.altKey && !event.shiftKey && { b: 1, i: 1, u: 1 }[key]) {
      event.preventDefault();
      toggle({ b: 'bold', i: 'italic', u: 'underline' }[key]);
    } else return;
    event.stopPropagation();
  });

  return {
    selection,
    restore,
    toggle,
    marked,
    undo: () => step(undo, redo),
    redo: () => step(redo, undo),
    canUndo: () => undo.length > 0,
    /** The style of the paragraph the selection starts in, or null for the default. */
    styleAtSelection() { const s = selection(); return s ? styleOf(P(s.a.ix)) : undefined; },
    async setStyle(id) {
      const s = selection();
      if (!s || !ctx.writable) return;
      await edit(() => { for (const x of spans(s)) setStyle(x.p, id); return s; });
    },
    /**
     * Run `fn({ s, P, spans, cutSelection, ixOf })` on the XML as one undo step (docxCommands.js). It returns where the
     * caret goes, as `edit` takes it; false undoes nothing and changes nothing. `anywhere`: no selection needed (page setup).
     */
    run(fn, { anywhere = false } = {}) {
      if (!ctx.writable) return false;
      const s = selection();
      if (!s && !anywhere) { ctx.setStatus('Put the cursor in the document first'); return false; }
      return edit(() => fn({ s, P, spans: s ? spans(s) : [], cutSelection, ixOf }));
    },
    /** `text` typed at the selection (lines become paragraphs), as one undo step: Insert's text from a file, the date. */
    typeText(text) {
      const s = selection();
      if (!s || !ctx.writable) { ctx.setStatus('Put the cursor in the document first'); return false; }
      return typeOver(s, text);
    },
    /** Units `[from, to)` of paragraph `ix` replaced by `text` (find and replace), as one undo step. */
    replaceUnits(ix, from, to, text) {
      if (!ctx.writable) return false;
      return edit(() => { replaceText(P(ix), from, to, text); return { p: P(ix), at: from + text.length }; });
    },
    /** Typing not yet written into the XML, written now (before a save). */
    flush: syncAll,
    /** A new document: no history from the last one. */
    reset() { undo = []; redo = []; pending.clear(); endBurst(); },
    MARKS,
  };
}
