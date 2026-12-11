/*
 * A presentation (a `.slides` file in the vault): slides of positioned elements, as Google Slides
 * and Canva hold them, in plain JSON so the file stays readable, diffable and the assistant's.
 *
 *   { integra: 'slides', version: 1, theme, slides: [{ id, background, notes, elements: [
 *       { id, type: 'text', x, y, w, h, role, size, color, align, valign, bullets, paras: [{ runs: [{ text, b, i, u, color }] }] },
 *       { id, type: 'image', x, y, w, h, src },                       // src: a vault path (media/…)
 *       { id, type: 'shape', shape: 'rect'|'ellipse'|'line', x, y, w, h, fill, stroke, radius } ] }] }
 *
 * The slide is 1280 × 720. A theme gives the colours and the two faces (headings and body); a slide
 * or an element may override a colour. Layouts are where a new slide's boxes start.
 *
 * `clean()` is the gate for a file read from disk: anything a stranger's file could put here is
 * bounded and rebuilt, never trusted.
 */

export const W = 1280, H = 720;

export const THEMES = {
  paper: { name: 'Paper', bg: '#dedede', text: '#1d1d1f', muted: '#4d4d52', accent: '#940302', heading: 'serif', body: 'serif' },
  ink: { name: 'Ink', bg: '#0b0b0c', text: '#e4e4e0', muted: '#9a9aa0', accent: '#d8c79f', heading: 'serif', body: 'serif' },
  crimson: { name: 'Crimson', bg: '#7d0a1c', text: '#fbf7ef', muted: '#e6c9c9', accent: '#d8c79f', heading: 'serif', body: 'sans' },
  sand: { name: 'Sand', bg: '#ece3cc', text: '#2a2416', muted: '#7a6c4c', accent: '#8f7038', heading: 'serif', body: 'serif' },
  slate: { name: 'Slate', bg: '#1f2a36', text: '#eef2f6', muted: '#a9b6c3', accent: '#7fb3d5', heading: 'sans', body: 'sans' },
  chalk: { name: 'Chalk', bg: '#ffffff', text: '#222326', muted: '#6e7079', accent: '#2f6fd6', heading: 'sans', body: 'sans' },
};
export const FACES = { serif: 'var(--font-prose)', sans: 'var(--font-ui)', mono: 'var(--font-mono)' };

let counter = 0;
export const newId = () => `${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A text box. `role` is 'title', 'subtitle' or 'body': it picks the face and the placeholder. */
export function textBox(role, x, y, w, h, extra = {}) {
  const size = { title: 54, subtitle: 28, body: 26 }[role] || 26;
  return { id: newId(), type: 'text', role, x, y, w, h, size, color: null, align: 'left', valign: 'top', bullets: role === 'body', paras: [{ runs: [] }], ...extra };
}
export const PLACEHOLDERS = { title: 'Click to add title', subtitle: 'Click to add subtitle', body: 'Click to add text' };

/** The layouts a new slide can start from, as Google Slides offers them. */
export const LAYOUTS = {
  title: { name: 'Title slide', make: () => [textBox('title', 120, 230, 1040, 130, { size: 64, align: 'center', valign: 'bottom', bullets: false }), textBox('subtitle', 200, 380, 880, 80, { align: 'center' })] },
  content: { name: 'Title and body', make: () => [textBox('title', 80, 50, 1120, 100, { valign: 'bottom' }), textBox('body', 80, 175, 1120, 480)] },
  section: { name: 'Section header', make: () => [textBox('title', 80, 270, 1120, 120, { size: 60, bullets: false }), textBox('subtitle', 80, 400, 1120, 70, { bullets: false })] },
  two: { name: 'Two columns', make: () => [textBox('title', 80, 50, 1120, 100, { valign: 'bottom' }), textBox('body', 80, 175, 540, 480), textBox('body', 660, 175, 540, 480)] },
  only: { name: 'Title only', make: () => [textBox('title', 80, 50, 1120, 100, { valign: 'bottom' })] },
  big: { name: 'Big number', make: () => [textBox('title', 80, 150, 1120, 260, { size: 160, align: 'center', valign: 'bottom', bullets: false }), textBox('subtitle', 160, 430, 960, 90, { align: 'center' })] },
  blank: { name: 'Blank', make: () => [] },
};

export function newSlide(layout = 'content') {
  return { id: newId(), background: null, notes: '', elements: (LAYOUTS[layout] || LAYOUTS.content).make() };
}
export function newDeck(title = '') {
  const first = newSlide('title');
  if (title) first.elements[0].paras = [{ runs: [{ text: title }] }];
  return { integra: 'slides', version: 1, theme: 'paper', slides: [first] };
}

/** An element (or a slide) copied with new ids. */
export function copyOf(item) {
  const copy = JSON.parse(JSON.stringify(item));
  copy.id = newId();
  if (copy.elements) for (const e of copy.elements) e.id = newId();
  return copy;
}

/** The plain text of a text element, paragraph by line. */
export const textOf = (e) => (e.paras || []).map((p) => p.runs.map((r) => r.text).join('')).join('\n');

// --- reading a file ---------------------------------------------------------------------------------
const LIMITS = { slides: 500, elements: 200, paras: 400, runs: 400, text: 20000, notes: 20000 };
const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
const color = (v) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null);
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const pick = (v, list, d) => (list.includes(v) ? v : d);

function cleanElement(e) {
  if (!e || typeof e !== 'object') return null;
  const base = { id: str(e.id, 40) || newId(), x: num(e.x, -W, 2 * W, 0), y: num(e.y, -H, 2 * H, 0), w: num(e.w, 4, 4 * W, 200), h: num(e.h, 4, 4 * H, 100) };
  if (e.type === 'text') {
    const paras = (Array.isArray(e.paras) ? e.paras : []).slice(0, LIMITS.paras).map((p) => ({
      runs: (Array.isArray(p?.runs) ? p.runs : []).slice(0, LIMITS.runs).map((r) => ({
        text: str(r?.text, LIMITS.text), ...(r?.b ? { b: true } : {}), ...(r?.i ? { i: true } : {}), ...(r?.u ? { u: true } : {}), ...(color(r?.color) ? { color: color(r.color) } : {}),
      })).filter((r) => r.text),
    }));
    return { ...base, type: 'text', role: pick(e.role, ['title', 'subtitle', 'body'], 'body'), size: num(e.size, 6, 400, 26), color: color(e.color),
      align: pick(e.align, ['left', 'center', 'right'], 'left'), valign: pick(e.valign, ['top', 'middle', 'bottom'], 'top'), bullets: Boolean(e.bullets),
      paras: paras.length ? paras : [{ runs: [] }] };
  }
  // A picture only from inside the vault: a relative path, no climbing out, no scheme.
  if (e.type === 'image') {
    const src = str(e.src, 1024);
    if (!src || /^[a-z]+:|^\/|(^|\/)\.\.(\/|$)|\\/i.test(src)) return null;
    return { ...base, type: 'image', src };
  }
  if (e.type === 'shape') {
    return { ...base, type: 'shape', shape: pick(e.shape, ['rect', 'ellipse', 'line'], 'rect'), fill: color(e.fill), stroke: color(e.stroke), radius: num(e.radius, 0, 400, 0) };
  }
  return null;
}

/** A deck read from a file, bounded and rebuilt. Throws on what is not a presentation. */
export function clean(raw) {
  if (!raw || typeof raw !== 'object' || raw.integra !== 'slides') throw new Error('This is not an Integra presentation');
  const slides = (Array.isArray(raw.slides) ? raw.slides : []).slice(0, LIMITS.slides).map((s) => ({
    id: str(s?.id, 40) || newId(),
    background: color(s?.background),
    notes: str(s?.notes, LIMITS.notes),
    elements: (Array.isArray(s?.elements) ? s.elements : []).slice(0, LIMITS.elements).map(cleanElement).filter(Boolean),
  }));
  return { integra: 'slides', version: 1, theme: THEMES[raw.theme] ? raw.theme : 'paper', slides: slides.length ? slides : [newSlide('title')] };
}
export const serialize = (deck) => `${JSON.stringify(deck, null, 1)}\n`;
