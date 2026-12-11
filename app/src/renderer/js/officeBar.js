/*
 * The office bars (docxBar.js, sheetBar.js, deckBar.js) — the Word editor's, the spreadsheet's and the
 * presentation editor's — share their parts here: Integra's own dropdowns (not the system's), the
 * colour swatches, the small popover they open in, and the tidying of the line of tools: groups
 * that step into the » menu on a narrow window, and neighbouring groups joined into one pill.
 */

import { el as node } from './dom.js';
import { menu } from './contextMenu.js';

/**
 * The line of tools never wraps. When the bar is too narrow, groups go into a » menu at the end of
 * the line, lowest priority first (a group's `data-priority`, higher kept longer; the dropdowns are
 * kept to the last), and come back as it widens — so the line stays one level row, centred.
 * `info` (the word or slide count on the left) gives way before any tool does.
 */
export function fitLine(row, { info } = {}) {
  const more = node('button', 'tb-button office-overflow');
  more.type = 'button';
  more.title = 'More tools';
  more.setAttribute('aria-label', 'More tools');
  more.textContent = '»';
  more.addEventListener('mousedown', (e) => e.preventDefault());
  more.addEventListener('click', () => {
    const r = more.getBoundingClientRect();
    const hidden = groups().filter((g) => g.classList.contains('is-overflowed'));
    const entries = [];
    for (const g of hidden) {
      if (entries.length) entries.push('-');
      for (const b of g.querySelectorAll('button')) {
        entries.push({ label: b.getAttribute('aria-label') || b.textContent, run: () => b.click() });
      }
    }
    menu(r.left, r.bottom + 4, entries);
  });
  row.append(more);
  const groups = () => [...row.children].filter((c) => c.classList.contains('docx-group') && !c.hidden);
  let busy = false;
  const fit = () => {
    if (busy) return;
    busy = true;
    for (const g of groups()) if (!watched.has(g)) { watched.add(g); watch.observe(g); }
    for (const g of row.querySelectorAll('.is-overflowed')) g.classList.remove('is-overflowed');
    info?.classList.remove('is-overflowed');
    more.hidden = true;
    const over = () => row.scrollWidth > row.clientWidth + 1;
    if (over() && info) info.classList.add('is-overflowed');
    if (over()) {
      more.hidden = false;
      // Lowest priority first; among equals, the last on the line first.
      const order = groups().map((g, i) => ({ g, i, p: Number(g.dataset.priority || 1) })).sort((a, b) => a.p - b.p || b.i - a.i);
      for (const { g } of order) { if (!over()) break; g.classList.add('is-overflowed'); }
    }
    tidy();
    busy = false;
  };
  const tidy = tidyLines(row, { observe: false });
  // Fit again when the bar resizes, when a group's own width changes (a font's name in its dropdown, a
  // group shown or hidden) and when the app's faces finish loading — any of them can push the line over.
  const watch = new ResizeObserver(() => requestAnimationFrame(fit));
  const watched = new WeakSet();
  watch.observe(row.parentElement);
  document.fonts?.ready.then(() => requestAnimationFrame(fit));
  return fit;
}

/** Where a menu opened from a tool in the » menu goes: under the » itself, as the tool is hidden. */
export const anchorOf = (el) => (el?.closest?.('.is-overflowed')?.parentElement?.querySelector(':scope > .office-overflow') || el);

export function tidyLines(row, { observe = true } = {}) {
  const tidy = () => {
    const seps = [...row.querySelectorAll(':scope > .docx-sep')];
    for (const s of seps) s.classList.remove('is-edge');
    for (const s of seps) {
      const before = visibleSibling(s, -1), after = visibleSibling(s, 1);
      s.classList.toggle('is-edge', !before || !after);
    }
    // Pills: a `data-join` group shares the pill of the group shown before it.
    const shown = [...row.children].filter((g) => g.classList.contains('docx-group') && !g.hidden && !g.classList.contains('is-overflowed'));
    shown.forEach((g, i) => {
      const joined = i > 0 && 'join' in g.dataset;
      g.classList.toggle('is-joined', joined);
      shown[i - 1]?.classList.toggle('joins-next', joined);
    });
    shown.at(-1)?.classList.remove('joins-next');
  };
  if (observe) new ResizeObserver(() => requestAnimationFrame(tidy)).observe(row);
  return tidy;
}

function visibleSibling(node, dir) {
  for (let n = dir < 0 ? node.previousElementSibling : node.nextElementSibling; n; n = dir < 0 ? n.previousElementSibling : n.nextElementSibling) {
    if (n.classList.contains('docx-sep') || n.classList.contains('office-overflow')) continue;
    if (!n.hidden && !n.classList.contains('is-overflowed')) return n;
  }
  return null;
}

// --- the bars' own controls ----------------------------------------------------------------------------

const SVG = 'http://www.w3.org/2000/svg';
function chevron() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'office-chevron');
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', 'M7 10l5 5 5-5');
  svg.append(p);
  return svg;
}

/**
 * A dropdown in Integra's manner instead of the system's: a word and a chevron, as wide as its word,
 * opening the app's own menu. `items()` gives `[{ label, value, style }]` when it opens (so a font
 * list can show each font in its face); `pick(value)` runs the choice. Pressing it never takes the
 * focus, so a document's selection is still there when the choice lands.
 */
export function dropdown({ cls = '', title, items, pick, placeholder = '' }) {
  const button = node('button', `tb-button office-drop ${cls}`.trim());
  button.type = 'button';
  button.title = title;
  button.setAttribute('aria-label', title);
  button.setAttribute('aria-haspopup', 'menu');
  const text = node('span', 'office-drop-text', placeholder);
  button.append(text, chevron());
  button.addEventListener('mousedown', (e) => e.preventDefault());
  let current = null;
  button.addEventListener('click', () => {
    const r = anchorOf(button).getBoundingClientRect();
    menu(r.left, r.bottom + 4, items().map((it) => (it === '-' ? it : { ...it, checked: it.value === current, run: () => pick(it.value) })));
  });
  return {
    el: button,
    /** Show `label` (and a value for the menu's tick); `style` previews it (a font's face). */
    set(value, label = value, style = {}) {
      current = value;
      text.textContent = label || placeholder;
      text.removeAttribute('style');
      Object.assign(text.style, style);
    },
    get value() { return current; },
  };
}

/**
 * A word and a chevron opening a menu of commands (Insert ▾): `items()` gives the menu's entries
 * as explorerActions `menu` takes them, built when it opens.
 */
export function menuButton({ label, title = label, cls = '', items }) {
  const button = node('button', `tb-button office-drop office-menu ${cls}`.trim());
  button.type = 'button';
  button.title = title;
  button.setAttribute('aria-label', title);
  button.setAttribute('aria-haspopup', 'menu');
  button.append(node('span', 'office-drop-text', label), chevron());
  button.addEventListener('mousedown', (e) => e.preventDefault());
  button.addEventListener('click', () => {
    const r = anchorOf(button).getBoundingClientRect();
    menu(r.left, r.bottom + 4, items(button));
  });
  return button;
}

let openPop = null;
/** A small panel under `anchor` (a swatch grid, a field); closes on a click elsewhere or Escape. */
export function popover(anchor, content, cls = '') {
  // Its own button closes it, as everywhere else; the detached stand-in keeps callers' code simple.
  if (openPop?.anchor === anchor) { openPop.close(); const gone = node('div'); gone.close = () => {}; return gone; }
  openPop?.close();
  const pop = node('div', `office-pop ${cls}`.trim());
  pop.append(content);
  document.body.append(pop);
  const r = anchorOf(anchor).getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`;
  pop.style.top = `${r.bottom + 6}px`;
  const away = (e) => { if (!pop.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) close(); };
  const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  function close() { pop.remove(); removeEventListener('mousedown', away, true); removeEventListener('keydown', esc, true); if (openPop === pop) openPop = null; }
  setTimeout(() => { addEventListener('mousedown', away, true); addEventListener('keydown', esc, true); });
  pop.close = close;
  pop.anchor = anchor;
  openPop = pop;
  return pop;
}

/**
 * Colours as a grid of swatches, in titled sections: `[{ title, none, colours: [[value, css, name]], pick }]`.
 * `none` is the section's "no colour" choice (Automatic, No highlight) — a word, not a swatch.
 */
export function swatches(anchor, sections) {
  const box = node('div', 'office-swatches');
  let pop;
  for (const s of sections) {
    const head = node('div', 'office-swatch-head');
    head.append(node('span', 'office-swatch-title', s.title));
    if (s.none) {
      const none = node('button', 'office-swatch-none', s.none);
      none.type = 'button';
      none.addEventListener('mousedown', (e) => e.preventDefault());
      none.addEventListener('click', () => { pop.close(); s.pick(null); });
      head.append(none);
    }
    const grid = node('div', 'office-swatch-grid');
    for (const [value, css, name] of s.colours) {
      const b = node('button', 'office-swatch');
      b.type = 'button';
      b.title = name || css;
      b.setAttribute('aria-label', b.title);
      b.style.setProperty('--swatch', css);
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => { pop.close(); s.pick(value); });
      grid.append(b);
    }
    box.append(head, grid);
  }
  pop = popover(anchor, box, 'is-swatches');
  return pop;
}
