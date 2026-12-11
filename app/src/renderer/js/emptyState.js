/*
 * The middle panel when there is nothing to edit: the mark, alone — until the pointer reaches it.
 *
 * The words that used to stand under it — "Nothing open", the way to start a note, and an offer to
 * open another vault — are gone. Every one of them was said elsewhere already: the file list is the
 * notes themselves, the panel's own hints carry the keys, and the footer's vault switcher opens
 * vaults. What this panel has to say now, it says by being empty.
 *
 * Hovered (or tabbed into), the mark gives way to the available views and creation actions,
 * each with its current shortcut. The list wraps or scrolls to fit the editor
 * (emptyState.css). With no vault there is nothing to make, so the mark stays.
 *
 * The caller still tells the two situations apart — no vault at all, or a vault with nothing open —
 * because they are not the same thing to arrive at, even though both draw the same mark.
 *
 * @param {object} els the panel's element: `emptyState`
 * @param {() => void} onEmpty called whenever the panel shows — to close a media viewer
 * @param {object} [keys] `run(actionId)` and `label(actionId)` (the bound key, formatted), read late
 */

const NS = 'http://www.w3.org/2000/svg';
const path = (d) => ['path', { d }];

/** A 24-unit line icon, stroked in the row's colour. */
export function icon(parts) {
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: 20, height: 20, fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  for (const [tag, attrs] of parts) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  return svg;
}

/** Two equal outlines grow from the top centre and meet at the bottom centre. */
function trace(observer) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'es-trace');
  svg.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 2; i++) {
    const line = document.createElementNS(NS, 'path');
    line.setAttribute('pathLength', '100');
    svg.append(line);
  }
  // Recalculate when tiles wrap, and before entry when corner settings may have changed.
  svg.updateTrace = () => {
    const w = svg.clientWidth, h = svg.clientHeight, inset = 0.75;
    if (w <= 1.5 || h <= 1.5) return;
    const r = Math.max(0, Math.min(w / 2 - inset, h / 2 - inset,
      parseFloat(getComputedStyle(svg.parentElement).borderTopLeftRadius) - 1));
    const right = w - inset, bottom = h - inset;
    svg.children[0].setAttribute('d', `M ${w / 2} ${inset} H ${right - r} Q ${right} ${inset} ${right} ${inset + r} V ${bottom - r} Q ${right} ${bottom} ${right - r} ${bottom} H ${w / 2}`);
    svg.children[1].setAttribute('d', `M ${w / 2} ${inset} H ${inset + r} Q ${inset} ${inset} ${inset} ${inset + r} V ${bottom - r} Q ${inset} ${bottom} ${inset + r} ${bottom} H ${w / 2}`);
  };
  observer.observe(svg);
  return svg;
}

export const OPTIONS = [
  { action: 'toggleGoals', label: 'Goals',
    icon: [path('M9.5 18h5M10.5 21h3'), path('M12 3a6 6 0 0 0-3.6 10.8c.7.5 1.1 1.3 1.1 2.1V16h5v-.1c0-.8.4-1.6 1.1-2.1A6 6 0 0 0 12 3z')] },
  { action: 'toggleCurriculum', label: 'Curriculum',
    icon: [path('M12 6.5c-2.4-1.6-5-1.9-7.5-1v13c2.5-.9 5.1-.6 7.5 1 2.4-1.6 5-1.9 7.5-1v-13c-2.5-.9-5.1-.6-7.5 1z'), path('M12 6.5v13')] },
  { action: 'openNetworks', label: 'Networks',
    icon: [path('M12 7v5M5 12h14M5 12v5M19 12v5'), ['rect', { x: 9, y: 2, width: 6, height: 5, rx: 1 }], ['rect', { x: 2, y: 17, width: 6, height: 5, rx: 1 }], ['rect', { x: 16, y: 17, width: 6, height: 5, rx: 1 }]] },
  { action: 'toggleAtlas', label: 'Atlas',
    icon: [path('m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z')] },
  { action: 'toggleNews', label: 'News',
    icon: [path('M5 4h14v16H5z M8 8h8 M8 11h5 M8 14h8 M8 17h8')] },
  { action: 'toggleBrowser', label: 'Web browser',
    icon: [['circle', { cx: 12, cy: 12, r: 9 }], path('M3 12h18 M12 3c5 5 5 13 0 18-5-5-5-13 0-18z M5 7h14 M5 17h14')] },
  { action: 'toggleCommunity', label: 'Community',
    icon: [['circle', { cx: 8, cy: 8, r: 3 }], ['circle', { cx: 17, cy: 9, r: 2.5 }], path('M2 20v-2a6 6 0 0 1 12 0v2 M15 14a5 5 0 0 1 7 4v2')] },
  { action: 'newNote', label: 'New note',
    icon: [path('M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6'), path('M18.4 2.6a2 2 0 0 1 2.9 2.9L12 14.8l-3.6.8.8-3.6z')] },
  { action: 'newDocument', label: 'New document',
    icon: [path('M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z'), path('M14 3v5h5'), path('M9 13h6M9 17h6M9 9h2')] },
  { action: 'newSpreadsheet', label: 'New spreadsheet',
    icon: [['rect', { x: 3.5, y: 4, width: 17, height: 16, rx: 2 }], path('M3.5 9.5h17M3.5 15h17M9.5 4v16')] },
  { action: 'newPresentation', label: 'New presentation',
    icon: [['rect', { x: 3, y: 4, width: 18, height: 12, rx: 2 }], path('M12 16v4M8.5 20h7'), path('M8 12V9.5M12 12V8M16 12v-1.5')] },
  { action: 'toggleExplorer', label: 'File explorer',
    icon: [path('M3.5 7v10.5A1.5 1.5 0 0 0 5 19h14a1.5 1.5 0 0 0 1.5-1.5v-8A1.5 1.5 0 0 0 19 8h-7.5L9.8 5.5H5A1.5 1.5 0 0 0 3.5 7z')] },
];

export function emptyState(els, onEmpty, keys) {
  const root = els.emptyState;
  root.replaceChildren();

  const mark = document.createElement('span');
  mark.className = 'es-mark';
  mark.setAttribute('role', 'img');
  mark.setAttribute('aria-label', 'Integra');
  mark.append(Object.assign(document.createElement('span'), { className: 'logo logo-hero' }));

  const list = document.createElement('div');
  list.className = 'es-options';
  list.style.setProperty('--count', OPTIONS.length);
  const views = document.createElement('div'); views.className = 'es-views';
  const create = document.createElement('div'); create.className = 'es-create';
  // Two groups of identical tiles — eight views (the file explorer is one) over four kinds of
  // new file — so every row holds the same number and the block is symmetric about its centre.
  for (const [group, label] of [[views, 'Views'], [create, 'Create']]) {
    group.setAttribute('role', 'group'); group.setAttribute('aria-label', label);
  }
  list.append(views, create);
  const traceObserver = new ResizeObserver(entries => entries.forEach(({ target }) => target.updateTrace()));
  const chips = OPTIONS.map((option, i) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'es-option';
    button.dataset.action = option.action;
    button.style.setProperty('--i', i);
    const label = document.createElement('span');
    label.className = 'es-label';
    label.textContent = option.label;
    const kbd = document.createElement('kbd');
    kbd.className = 'es-key';
    const outline = trace(traceObserver);
    button.append(icon(option.icon), label, kbd, outline);
    button.addEventListener('pointerenter', outline.updateTrace);
    button.addEventListener('focus', outline.updateTrace);
    button.addEventListener('click', () => { button.blur(); keys?.run(option.action); });
    (option.action.startsWith('new') ? create : views).append(button);
    return kbd;
  });

  // Keys can be rebound in Settings, so they are read each time the rows are about to show.
  const paintKeys = () => chips.forEach((kbd, i) => {
    const text = keys?.label(OPTIONS[i].action) || '';
    kbd.textContent = text;
    kbd.hidden = !text;
  });
  root.addEventListener('pointerenter', paintKeys);
  root.addEventListener('focusin', paintKeys);
  root.append(mark, list);
  // Opens on the mark itself. Once open it holds over the rows' block — the gaps between them
  // included — and a few pixels past its edge, so a slight overshoot keeps it, and lets go a beat
  // after the pointer is clear of that, so leaving brings the mark back promptly.
  let vault = true; let closing = 0;
  const open = (on) => { if (on) paintKeys(); clearTimeout(closing); closing = 0; root.toggleAttribute('data-open', on && vault); };
  const inside = (el, e, m = 0) => { const r = el.getBoundingClientRect(); return e.clientX >= r.left - m && e.clientX <= r.right + m && e.clientY >= r.top - m && e.clientY <= r.bottom + m; };
  document.addEventListener('pointermove', (event) => {
    if (root.hidden || !vault || root.contains(document.activeElement)) return;
    if (!root.hasAttribute('data-open')) { if (inside(mark, event)) open(true); return; }
    if (inside(list, event, 10)) { clearTimeout(closing); closing = 0; } else if (!closing) closing = setTimeout(() => open(false), 80);
  });
  document.documentElement.addEventListener('pointerleave', () => { if (!closing && root.hasAttribute('data-open')) closing = setTimeout(() => open(false), 80); });
  root.addEventListener('focusin', () => open(true));
  root.addEventListener('focusout', (event) => { if (!root.contains(event.relatedTarget)) open(false); });

  return function setEmptyState(mode) {
    if (mode === 'note') {
      root.hidden = true;
      open(false);
      return;
    }
    onEmpty?.();
    root.dataset.mode = mode;
    vault = mode !== 'no-vault';
    list.inert = !vault;
    if (!vault) open(false);
    root.hidden = false;
  };
}
