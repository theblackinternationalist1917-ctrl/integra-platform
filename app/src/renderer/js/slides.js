/*
 * Presenting a note as slides.
 *
 * A presentation is a note: slides are separated by a line of `---`, and everything a note can
 * hold — maths, diagrams, callouts, tables, pictures, embeds, links — is drawn on a slide by the
 * same renderers as reading view (preview.js), so nothing has to be learnt twice. Lines after a
 * `Note:` line are the speaker's, shown only in the presenter strip.
 *
 * Where Keynote and PowerPoint ask for a layout per slide, the slide's own content decides: a
 * slide that is only a heading (and perhaps a line under it) is a title slide, centred; anything
 * else is set from the top, its heading as the title. Presenting starts at the slide the cursor
 * is on, and closing leaves the cursor on the slide you stopped at.
 *
 *   → Space PageDown click   next        ← PageUp Backspace   back       Home / End   first / last
 *   O   all slides          N   speaker notes and timer       Esc         back to the note
 */

import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { ensureSyntaxTree, syntaxHighlighting } from '@codemirror/language';
import { reading } from './livePreview.js';
import { renderers } from './preview.js';
import { markdownWithCode } from './code.js';
import { highlight } from './highlight.js';
import { files, fullEmbeds } from './embeds.js';
import { splitSlides, isTitle } from './slidesSplit.js';

import { el } from './dom.js';


/**
 * Present `text` (the note at `path`) over the whole window, from the slide at line `fromLine`.
 * Resolves with the line of the slide it closed on.
 */
export async function present({ text, path, vault, fromLine = 1, onOpenWikiLink = () => {} }) {
  const slides = splitSlides(text);
  if (!slides.length) return null;
  let at = Math.max(0, slides.findLastIndex((s) => s.line <= fromLine));
  const all = await files(vault);

  const root = el('div', 'slides');
  root.tabIndex = -1;
  const deck = el('div', 'slides-deck');
  const strip = el('div', 'slides-strip');
  const notesBox = el('div', 'slides-notes');
  const meta = el('div', 'slides-meta');
  strip.append(notesBox, meta);
  strip.hidden = true;
  root.append(deck, strip);
  document.body.append(root);

  const views = [];
  const stages = slides.map((slide, i) => {
    const stage = el('div', `slide${isTitle(slide.body) ? ' is-title' : ''}`);
    stage.dataset.index = String(i + 1);
    const page = el('div', 'slide-page');
    stage.append(page);
    const state = EditorState.create({
      doc: slide.body,
      extensions: [
        EditorView.lineWrapping, markdownWithCode(), syntaxHighlighting(highlight),
        reading.of(true), EditorView.editable.of(false), EditorState.readOnly.of(true), fullEmbeds.of(true),
        renderers({ onOpenWikiLink: (t, e, c) => { finish(); onOpenWikiLink(t, e, c); }, onOpenTag() {}, getNotePath: () => path, getNotes: () => all, vault }),
      ],
    });
    ensureSyntaxTree(state, state.doc.length, 2000);
    const view = new EditorView({ parent: page, state });
    view.dom.classList.add('editor', 'is-reading');
    view.viewState.printing = true; // the whole slide, not the part CodeMirror thinks is on screen
    views.push(view);
    stage.addEventListener('click', (e) => { if (overview) { e.stopPropagation(); overview = false; go(i); } });
    deck.append(stage);
    return stage;
  });

  let overview = false, showNotes = false, started = Date.now(), resolve;
  const done = new Promise((r) => { resolve = r; });

  /** The 1280×720 slide scaled to the window, letterboxed. */
  function fit() {
    const w = root.clientWidth, h = root.clientHeight - (showNotes ? strip.offsetHeight : 0);
    const scale = Math.min(w / 1280, h / 720);
    root.style.setProperty('--slide-scale', String(scale));
    root.style.setProperty('--thumb-scale', String(Math.min(0.24, (w - 96) / 4 / 1280)));
  }
  function draw() {
    root.classList.toggle('is-overview', overview);
    stages.forEach((s, i) => s.classList.toggle('is-current', i === at));
    if (overview) stages[at].scrollIntoView({ block: 'nearest' });
    notesBox.textContent = slides[at].notes || 'No notes for this slide.';
    notesBox.classList.toggle('is-empty', !slides[at].notes);
    const mins = Math.floor((Date.now() - started) / 60000), secs = Math.floor(((Date.now() - started) % 60000) / 1000);
    meta.textContent = `${at + 1} / ${slides.length} · ${mins}:${String(secs).padStart(2, '0')}`;
    for (const v of views) v.requestMeasure();
  }
  const go = (i) => { at = Math.max(0, Math.min(slides.length - 1, i)); draw(); };
  const timer = setInterval(() => { if (showNotes) draw(); }, 1000);

  function finish() {
    clearInterval(timer);
    removeEventListener('keydown', onKey, true);
    removeEventListener('resize', fit);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    for (const v of views) v.destroy();
    root.remove();
    resolve(slides[at].line);
  }
  function onKey(e) {
    e.stopPropagation();
    const k = e.key;
    if (k === 'Escape') { e.preventDefault(); if (overview) { overview = false; draw(); } else finish(); return; }
    if (['ArrowRight', 'ArrowDown', ' ', 'PageDown', 'Enter'].includes(k)) { e.preventDefault(); if (overview && k === 'Enter') overview = false; go(overview && k === 'ArrowDown' ? at + 4 : at + 1); return; }
    if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(k)) { e.preventDefault(); go(overview && k === 'ArrowUp' ? at - 4 : at - 1); return; }
    if (k === 'Home') { e.preventDefault(); go(0); return; }
    if (k === 'End') { e.preventDefault(); go(slides.length - 1); return; }
    if (k.toLowerCase() === 'o' || k.toLowerCase() === 'g') { e.preventDefault(); overview = !overview; draw(); return; }
    if (k.toLowerCase() === 'n') { e.preventDefault(); showNotes = !showNotes; strip.hidden = !showNotes; fit(); draw(); }
  }
  addEventListener('keydown', onKey, true);
  addEventListener('resize', fit);
  deck.addEventListener('click', (e) => { if (!overview && !e.target.closest('a, .cm-chip-wikilink, button')) go(at + (e.clientX < root.clientWidth / 4 ? -1 : 1)); });
  root.requestFullscreen?.().catch(() => {}); // the window's own full screen where it may; the overlay covers it either way
  fit();
  draw();
  root.focus();
  return done;
}

/** Present the open note from the slide the cursor is on; afterwards the cursor is on the slide you stopped at. */
export async function presentNote(editor, vault, setStatus = () => {}) {
  if (!editor.isOpen) { setStatus('Open a note to present it'); return; }
  await editor.flush();
  const { state } = editor.view;
  const fromLine = state.doc.lineAt(state.selection.main.head).number;
  const end = await present({ text: editor.value, path: editor.path, vault, fromLine, onOpenWikiLink: (t, e, c) => editor.onOpenWikiLink?.(t, e, c) });
  if (end == null) { setStatus('This note has nothing to present'); return; }
  editor.gotoLine(Math.min(end, editor.view.state.doc.lines));
  editor.view.focus();
}
