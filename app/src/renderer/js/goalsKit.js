/*
 * The Goals pane's small shared parts: its icons (path data on a 24 grid at 1.6 stroke, like
 * every icon in the app), motion that honours the motion setting, and the few DOM helpers the
 * pane's modules all use.
 */

import { el, plainError as stripIpcError } from './dom.js';
import { calm } from './reveal.js';

export { el };

const SVG = 'http://www.w3.org/2000/svg';

export const GICONS = {
  bulb: ['M9.2 17.5h5.6', 'M10 20.5h4', 'M12 3.5a6 6 0 0 0-3.7 10.7c.7.6 1 1.3 1 2.1v1.2h5.4v-1.2c0-.8.3-1.5 1-2.1A6 6 0 0 0 12 3.5z'],
  lock: ['M7 11V8.5a5 5 0 0 1 10 0V11', 'M5.5 11h13v9h-13z'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  cross: ['M7 7l10 10', 'M17 7L7 17'],
  star: ['M12 4l2.4 5 5.4.6-4 3.8 1.1 5.4L12 16.1 7.1 18.8l1.1-5.4-4-3.8 5.4-.6z'],
  flag: ['M6 20.5V4', 'M6 4.5h11l-2.5 4 2.5 4H6'],
  question: ['M9.2 9a2.9 2.9 0 1 1 4.2 2.6c-.9.4-1.4 1.2-1.4 2.1v.8', 'M12 18h.01'],
  plus: ['M12 5v14', 'M5 12h14'],
  back: ['M14.5 6l-6 6 6 6'],
  fit: ['M4 9V4h5', 'M20 9V4h-5', 'M4 15v5h5', 'M20 15v5h-5'],
  zoomIn: ['M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z', 'M15.5 15.5L20 20', 'M10.5 8v5', 'M8 10.5h5'],
  zoomOut: ['M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z', 'M15.5 15.5L20 20', 'M8 10.5h5'],
  undo: ['M9 6L4.5 10.5 9 15', 'M4.5 10.5h9.5a5 5 0 0 1 0 10H11'],
  redo: ['M15 6l4.5 4.5L15 15', 'M19.5 10.5H10a5 5 0 0 0 0 10h3'],
  minus: ['M5 12h14'],
  more: ['M6 12h.01', 'M12 12h.01', 'M18 12h.01'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  calendar: ['M4.5 6.5h15v13h-15z', 'M4.5 10.5h15', 'M8.5 4v4', 'M15.5 4v4'],
  map: ['M12 5v4', 'M12 9L6.5 15', 'M12 9l5.5 6', 'M6.5 15v4', 'M17.5 15v4'],
  list: ['M9 6h11', 'M9 12h11', 'M9 18h11', 'M4.5 6h.01', 'M4.5 12h.01', 'M4.5 18h.01'],
  spark: ['M12 3.5l1.6 4.9 4.9 1.6-4.9 1.6L12 16.5l-1.6-4.9L5.5 10l4.9-1.6z', 'M18.5 16l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z'],
  flame: ['M12 20.5c3.3 0 5.5-2.3 5.5-5.3 0-3.7-3.5-5.4-4-9.7-2.6 1.6-4 4.2-3.6 6.9-1-.5-1.6-1.4-1.8-2.6-1.3 1.5-1.6 3-1.6 4.4 0 3.1 2.2 6.3 5.5 6.3z'],
  file: ['M6 3.5h8l4 4v13H6z', 'M14 3.5v4h4'],
  note: ['M6 3.5h8l4 4v13H6z', 'M14 3.5v4h4', 'M9 12h6', 'M9 15.5h6'],
  up: ['M6 14.5l6-6 6 6'],
  down: ['M6 9.5l6 6 6-6'],
  trash: ['M5 7h14', 'M9.5 7V4.5h5V7', 'M7 7l1 13h8l1-13'],
  collapse: ['M8 9.5l4 4 4-4'],
  people: ['M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M3.5 19.5c.6-3 2.8-5 5.5-5s4.9 2 5.5 5', 'M15.5 5.3a3 3 0 0 1 0 5.4', 'M17 14.7c1.9.6 3.1 2.4 3.5 4.8'],
  import: ['M12 4v10.5', 'M8 10.5l4 4 4-4', 'M5 15.5v4h14v-4'],
  cursor: ['M6 4l12.5 7.2-5.6 1.4-2.6 5.4z'],
  pen: ['M4.5 19.5l1-4.2L15.8 5a1.9 1.9 0 0 1 2.7 0l.5.5a1.9 1.9 0 0 1 0 2.7L8.7 18.5z', 'M13.8 7l3.2 3.2'],
  eraser: ['M9 19.5h10.5', 'M5.3 15.3l8.9-8.9a1.8 1.8 0 0 1 2.6 0l2.3 2.3a1.8 1.8 0 0 1 0 2.6L11 19.5H9.5z', 'M9.5 11l5 5'],
  edit: ['M4.5 19.5h4l10-10-4-4-10 10z', 'M12.5 7.5l4 4'],
  book: ['M12 6.5c-2.4-1.6-5-1.9-7.5-1v13c2.5-.9 5.1-.6 7.5 1 2.4-1.6 5-1.9 7.5-1v-13c-2.5-.9-5.1-.6-7.5 1z', 'M12 6.5v13'],
  clip: ['M15.5 7.5l-6.3 6.3a1.8 1.8 0 0 0 2.5 2.5l6.6-6.6a3.5 3.5 0 0 0-5-5L6.7 11.3a5.2 5.2 0 0 0 7.4 7.4l5.4-5.4'],
};

export function gicon(name, className = 'g-icon') {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  for (const d of GICONS[name] ?? GICONS.file) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

export function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

/** A button with an icon, a label for assistive tech, and optional visible text. */
export function iconButton(name, label, className = 'g-btn', text) {
  const b = el('button', className);
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.appendChild(gicon(name));
  if (text) b.appendChild(el('span', null, text));
  return b;
}

export const EASE = 'cubic-bezier(0.22, 0.8, 0.2, 1)';
export const SPRING = 'cubic-bezier(0.34, 1.4, 0.64, 1)';
export { calm };

/** `el.animate`, or nothing when motion is reduced — resolved either way. */
export function motion(node, frames, options) {
  if (calm() || !node?.animate) return Promise.resolve();
  return node.animate(frames, { easing: EASE, fill: 'none', ...options }).finished.catch(() => {});
}

/** A number counting up to its value. */
export function countUp(node, to, from = 0) {
  if (calm() || from === to) { node.textContent = String(to); return; }
  const start = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - start) / 700);
    node.textContent = String(Math.round(from + (to - from) * (1 - (1 - k) ** 3)));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** A progress ring: a faint track and an arc for the share done. */
export function ring(progress, size = 44, stroke = 3, className = 'g-ring') {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const svg = svgEl('svg', { viewBox: `0 0 ${size} ${size}`, width: size, height: size, class: className, 'aria-hidden': 'true' });
  svg.appendChild(svgEl('circle', { cx: size / 2, cy: size / 2, r, class: 'g-ring-track', 'stroke-width': stroke }));
  const arc = svgEl('circle', { cx: size / 2, cy: size / 2, r, class: 'g-ring-arc', 'stroke-width': stroke,
    'stroke-dasharray': c, 'stroke-dashoffset': c * (1 - progress), transform: `rotate(-90 ${size / 2} ${size / 2})` });
  svg.appendChild(arc);
  svg.setArc = (p) => arc.setAttribute('stroke-dashoffset', String(c * (1 - p)));
  return svg;
}

/** An IPC error as the sentence inside it. */
export const plainError = (e) => stripIpcError(e) || 'Something went wrong';

/** A labelled field, in the style of the rest of the app's forms. */
export function field(label, control, hint) {
  const wrap = el('label', 'g-field');
  wrap.appendChild(el('span', 'g-label', label));
  wrap.appendChild(control);
  if (hint) wrap.appendChild(el('span', 'g-hint', hint));
  return wrap;
}

/** A small on/off switch with its words beside it. */
export function toggle(label, on, onChange) {
  const wrap = el('label', 'g-switch-row');
  const input = el('input', 'g-switch');
  input.type = 'checkbox';
  input.checked = on;
  input.addEventListener('change', () => onChange?.(input.checked));
  wrap.append(input, el('span', null, label));
  wrap.input = input;
  return wrap;
}

// --- dragging vault files in (from the file tree or the explorer) ------------------------------
export const PATHS = 'application/x-integra-paths';
export const carriesPaths = (event) => [...(event.dataTransfer?.types || [])].includes(PATHS);
/** Files from Finder (and not a drag from inside the app, which carries paths instead). */
export const carriesFiles = (event) => !carriesPaths(event) && [...(event.dataTransfer?.types || [])].includes('Files');
/** The files a drag carries: vault paths, folders left out (they have no extension). */
export function droppedPaths(event) {
  try {
    return JSON.parse(event.dataTransfer.getData(PATHS) || '[]')
      .filter((p) => typeof p === 'string' && /\.[a-z0-9]{1,8}$/i.test(p));
  } catch { return []; }
}
