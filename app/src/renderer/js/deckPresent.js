/*
 * A presentation played over the whole window, from slide `from`; resolves with the slide it ended on.
 *
 *   → Space PageDown click   next        ← PageUp Backspace   back       Home / End   first / last
 *   O   every slide (click one)          N   speaker notes and the time          Esc   back to editing
 *
 * The slides are the editor's own drawing (deckRender.js), scaled to the screen; the styles are
 * slides.css's, shared with presenting a note.
 */

import { W, H } from './deckModel.js';
import { slideNode } from './deckRender.js';

import { el } from './dom.js';

export function presentDeck(deck, from = 0) {
  return new Promise((resolve) => {
    let at = Math.max(0, Math.min(deck.slides.length - 1, from)), overview = false, notes = false;
    const started = Date.now();
    const root = el('div', 'slides deck-show');
    root.tabIndex = -1;
    const stage = el('div', 'slides-deck');
    const strip = el('div', 'slides-strip');
    const notesBox = el('div', 'slides-notes');
    const meta = el('div', 'slides-meta');
    strip.append(notesBox, meta);
    strip.hidden = true;
    root.append(stage, strip);
    document.body.append(root);

    const nodes = deck.slides.map((slide, i) => {
      const wrap = el('div', 'deck-show-slide');
      wrap.dataset.index = String(i + 1);
      wrap.append(slideNode(slide, deck));
      wrap.addEventListener('click', (e) => { if (overview) { e.stopPropagation(); overview = false; go(i); } });
      stage.append(wrap);
      return wrap;
    });

    function fit() {
      const w = root.clientWidth, h = root.clientHeight - (notes ? strip.offsetHeight : 0);
      root.style.setProperty('--show-scale', String(Math.min(w / W, h / H)));
      root.style.setProperty('--thumb-scale', String(Math.min(0.24, (w - 96) / 4 / W)));
    }
    function draw() {
      root.classList.toggle('is-overview', overview);
      nodes.forEach((n, i) => n.classList.toggle('is-current', i === at));
      if (overview) nodes[at].scrollIntoView({ block: 'nearest' });
      const text = deck.slides[at].notes.trim();
      notesBox.textContent = text || 'No notes for this slide.';
      notesBox.classList.toggle('is-empty', !text);
      const secs = Math.floor((Date.now() - started) / 1000);
      meta.textContent = `${at + 1} / ${deck.slides.length} · ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    }
    const go = (i) => { at = Math.max(0, Math.min(deck.slides.length - 1, i)); draw(); };
    const timer = setInterval(() => { if (notes) draw(); }, 1000);

    function finish() {
      clearInterval(timer);
      removeEventListener('keydown', onKey, true);
      removeEventListener('resize', fit);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      root.remove();
      resolve(at);
    }
    function onKey(e) {
      e.stopPropagation();
      const k = e.key;
      if (k === 'Escape') { e.preventDefault(); if (overview) { overview = false; draw(); } else finish(); }
      else if (['ArrowRight', 'ArrowDown', ' ', 'PageDown', 'Enter'].includes(k)) { e.preventDefault(); if (overview && k === 'Enter') overview = false; go(overview && k === 'ArrowDown' ? at + 4 : at + 1); }
      else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(k)) { e.preventDefault(); go(overview && k === 'ArrowUp' ? at - 4 : at - 1); }
      else if (k === 'Home') go(0);
      else if (k === 'End') go(deck.slides.length - 1);
      else if (/^[og]$/i.test(k)) { overview = !overview; draw(); }
      else if (/^n$/i.test(k)) { notes = !notes; strip.hidden = !notes; fit(); draw(); }
    }
    addEventListener('keydown', onKey, true);
    addEventListener('resize', fit);
    stage.addEventListener('click', (e) => { if (!overview) go(at + (e.clientX < root.clientWidth / 4 ? -1 : 1)); });
    root.requestFullscreen?.().catch(() => {});
    fit();
    draw();
    root.focus();
  });
}
