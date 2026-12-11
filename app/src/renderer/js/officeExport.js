/*
 * Export and print, as Office's File menu and Google's File ▸ Download have them, for the Word editor,
 * the spreadsheet and the slide editor: one button on each bar (beside find) opening
 *
 *   Export as PDF…   Print…   ─   a copy in each format the kind offers (Word, OpenDocument, CSV, PNG…)
 *
 * Each kind supplies its print HTML (`page()` → `{ css, body }`, docxExport.js, sheetExport.js,
 * deckExport.js) and its copies: `{ label, ext }` with `make()` (the bytes, or null for the file
 * itself), `convert` (macOS converts a Word document) or `image()` (a page drawn as a picture).
 * The main process (officeExport.js) draws, prints and saves them.
 * The file is saved first, so what is exported is what is on screen.
 */

import { menu } from './contextMenu.js';
import { anchorOf } from './officeBar.js';
import { plainError as plain } from './dom.js';

const SVG = 'http://www.w3.org/2000/svg';
const EXPORT_ICON = ['M12 14.5V4', 'M8 7.5L12 3.5l4 4', 'M5 12.5V19h14v-6.5'];

/** The fonts the app draws in, so the printed page uses the same faces. */
function faces() {
  const css = getComputedStyle(document.documentElement);
  return ['--font-ui', '--font-prose', '--font-mono'].map((v) => `${v}: ${css.getPropertyValue(v).trim() || 'serif'};`).join(' ');
}

/** A whole print page: no script, nothing fetched but what is inlined (the main process holds it to that). */
export function printHtml({ title = '', css = '', body = '' }) {
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><html><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">`
    + `<title>${esc(title)}</title><style>:root { ${faces()} } html, body { margin: 0; padding: 0; background: #fff; } ${css}</style></head>`
    + `<body>${body}</body></html>`;
}

/** An `<img>` drawn into a data URL (its own blob: or same-origin picture), for a print page that fetches nothing. */
export async function inlined(img) {
  try {
    if (!img.complete) await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
    canvas.getContext('2d').drawImage(img, 0, 0);
    return canvas.toDataURL('image/png');
  } catch { return ''; }
}

/**
 * The bar's Export button. `page()` resolves to the print page's `{ css, body }`; each of `copies`
 * is `{ label, ext, make }`, `make()` resolving to the copy's bytes, or null for the file itself.
 */
export function exportButton(ctx, { page, copies }) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'tb-button pdf-tb office-export';
  b.title = 'Export and print';
  b.setAttribute('aria-label', 'Export and print');
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'tb-icon');
  for (const d of EXPORT_ICON) { const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', d); svg.append(p); }
  b.append(svg);
  b.addEventListener('mousedown', (e) => e.preventDefault());
  const name = () => (ctx.path || '').split('/').pop();

  async function run(label, job) {
    try {
      await ctx.reader.flush();
      ctx.setStatus(`${label}…`);
      const done = await job();
      ctx.setStatus(done ? `Exported ${done.name} to ${done.folder}` : '');
    } catch (error) { ctx.setStatus(`Couldn't export ${name()} — ${plain(error)}`); }
  }
  const html = async () => printHtml({ title: name(), ...(await page()) });
  /** A copy: converted by the system (`convert`), a picture of a page (`image()` → print parts), or bytes made here. */
  const copy = async (c) => {
    if (c.convert) return ctx.api.office.convert(ctx.path, c.ext);
    if (c.image) return ctx.api.office.image(ctx.path, printHtml({ title: name(), ...(await c.image()) }), c.ext);
    return ctx.api.office.save(ctx.path, c.ext, await c.make());
  };
  const actions = {
    pdf: () => run('Making the PDF', async () => ctx.api.office.pdf(ctx.path, await html())),
    print: () => run('Opening the print dialog', async () => { await ctx.api.office.print(ctx.path, await html()); return null; }),
  };
  /** Every export: PDF, print, then each copy. */
  const entries = () => [
    { label: 'Export as PDF…', run: actions.pdf },
    { label: 'Print…', run: actions.print },
    '-',
    ...copies.map((c) => (c === '-' ? c : { label: `${c.label} (.${c.ext})…`, run: () => run('Exporting', () => copy(c)) })),
  ];
  const open = (x, y) => menu(x, y, entries());
  b.addEventListener('click', () => { const r = anchorOf(b).getBoundingClientRect(); open(r.left, r.bottom + 4); });
  return {
    el: b,
    ...actions,
    /** For the bar's ⋯ menu, as Obsidian's More options holds Export to PDF: the same choices, without a key. */
    more: (x, y) => [
      { label: 'Export as PDF…', run: actions.pdf },
      { label: 'Export as…', run: () => open(x, y) },
      { label: 'Print…', run: actions.print },
    ],
  };
}
