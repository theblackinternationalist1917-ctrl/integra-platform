/** Shared export contract for the dialog, print page and Electron host. */
export const SIZES = ['A4', 'Letter', 'Legal', 'A3', 'A5', 'Tabloid'];
export const MARGINS = { none: 0, narrow: 0.4, normal: 0.75, wide: 1 };
export const FONTS = [
  ['note', 'Note font'], ['serif', 'Serif'], ['sans', 'Sans serif'], ['mono', 'Monospace'],
];
export const FONT_STACKS = {
  serif: "Georgia, 'Times New Roman', serif",
  sans: "Arial, Helvetica, sans-serif",
  mono: "'Courier New', monospace",
};
export const SIDES = ['top', 'right', 'bottom', 'left'];
export const BAND = 0.45;
const LETTER = new Set(['US', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE', 'PR', 'GT', 'CR', 'PA', 'DO', 'SV', 'NI', 'BZ']);

export function defaults(country = '') {
  return {
    pageSize: LETTER.has(String(country).toUpperCase()) ? 'Letter' : 'A4',
    landscape: false, margins: 'normal',
    customMargins: { top: 19.05, right: 19.05, bottom: 19.05, left: 19.05 },
    scale: 100, font: 'note', fontSize: 0, lineHeight: 0,
    title: true, properties: false, pageNumbers: true, header: false, breakH1: false,
  };
}

const number = (value, fallback, min, max) => {
  if (typeof value !== 'number' && typeof value !== 'string') return fallback;
  if (value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
};

/** Persisted settings and IPC input are both untrusted. Zero typography values inherit the note. */
export function clean(raw = {}, country = '') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = {};
  const out = defaults(country);
  if (SIZES.includes(raw.pageSize)) out.pageSize = raw.pageSize;
  if (Object.hasOwn(MARGINS, raw.margins) || raw.margins === 'custom') out.margins = raw.margins;
  for (const side of SIDES) {
    out.customMargins[side] = number(raw.customMargins?.[side], out.customMargins[side], 0, 50);
  }
  out.scale = Math.round(number(raw.scale, out.scale, 50, 200));
  if (FONTS.some(([key]) => key === raw.font)) out.font = raw.font;
  out.fontSize = raw.fontSize === 0 ? 0 : number(raw.fontSize, 0, 6, 24);
  out.lineHeight = raw.lineHeight === 0 ? 0 : number(raw.lineHeight, 0, 1, 2.5);
  for (const flag of ['landscape', 'title', 'properties', 'pageNumbers', 'header', 'breakH1']) {
    if (typeof raw[flag] === 'boolean') out[flag] = raw[flag];
  }
  return out;
}

export function pageFlags(o) {
  return { title: o.title, properties: o.properties, breakH1: o.breakH1,
    font: o.font, fontSize: o.fontSize, lineHeight: o.lineHeight };
}

/** Custom margins are entered in millimetres; Chromium takes inches. */
export function pageMargins(o) {
  const sides = Object.fromEntries(SIDES.map(side => [side,
    o.margins === 'custom' ? o.customMargins[side] / 25.4 : MARGINS[o.margins],
  ]));
  if (o.header) sides.top = Math.max(sides.top, BAND);
  if (o.pageNumbers) sides.bottom = Math.max(sides.bottom, BAND);
  return sides;
}
