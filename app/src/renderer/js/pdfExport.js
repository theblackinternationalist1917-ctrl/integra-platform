/*
 * Export to PDF: the dialog. Pages on the left, settings on the right, Export at the bottom.
 *
 * The pages are the PDF itself — made by the main process (pdfExport.js there) and drawn here
 * with PDF.js — so the page count, where the breaks fall and the page numbers are all true.
 * Every change of setting makes the file again; it takes a fraction of a second, because the
 * note was laid out once and only the pagination is redone. Export writes the file previewed.
 *
 * Settings are remembered across exports, in prefs as `pdfExport`.
 */

import { loadPdf } from './pdfText.js';
import { plainError } from './assistantSettings.js';
import { SHOW } from './platform.js';
import { clean, SIZES, FONTS, SIDES, MARGINS as MARGIN_VALUES } from './pdfSettings.js';

const MARGINS = [['none', 'None'], ['narrow', 'Narrow'], ['normal', 'Normal'], ['wide', 'Wide'], ['custom', 'Custom']];
const FLAGS = [
  ['title', 'Note name as title'],
  ['properties', 'Properties'],
  ['pageNumbers', 'Page numbers'],
  ['header', 'Note name at the top of each page'],
  ['breakH1', 'New page for each top-level heading'],
];
const DEBOUNCE_MS = 180;

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const button = (label, cls, run) => {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', run);
  return b;
};

/** `exportPdf(path)` for the command, the menu and the key. `flush` saves the open note first. */
export function pdfExporter({ api, setStatus, flush }) {
  let active = null;
  return async function exportPdf(path) {
    if (active?.isConnected) { active.focus(); return; }
    if (!path || !/\.md$/i.test(path)) { setStatus('Open a note to export it'); return; }
    await flush?.();
    const saved = (await api.prefs.get()).pdfExport || {};
    const base = await api.pdf.defaults();
    if (active?.isConnected) return;
    active = open(api, path, clean({ ...base, ...saved }));
  };
}

function open(api, path, options) {
  const name = path.split('/').pop().replace(/\.md$/i, '');
  const dialog = el('dialog', 'pdf-dialog');
  dialog.setAttribute('aria-label', `Export ${name} to PDF`);

  const head = el('header', 'pdf-head');
  const title = el('h3', null, 'Export to PDF');
  const close = button('×', 'pdf-close', () => dialog.close());
  close.setAttribute('aria-label', 'Close PDF export');
  head.append(title, el('span', 'pdf-note', name), close);

  const desk = el('div', 'pdf-desk');
  const pages = el('div', 'pdf-pages');
  desk.append(pages);

  // --- settings --------------------------------------------------------------------------
  const side = el('form', 'pdf-export-side');
  // Remembered once the changes stop, with the preview: one write, not one per click.
  const changed = () => {
    done.hidden = true;
    seq += 1;
    exportButton.disabled = true;
    dialog.classList.add('is-busy');
    status.textContent = 'Typesetting…';
    schedule();
  };
  const select = (label, key, choices, parse = String) => {
    const row = el('label', 'pdf-row', label);
    const menu = el('select');
    menu.name = key;
    for (const [value, text] of choices) menu.append(new Option(text, value, false, String(options[key]) === String(value)));
    menu.addEventListener('change', () => { options[key] = parse(menu.value); changed(); });
    row.append(menu);
    return row;
  };
  const numeric = (label, key, min, max, step, value, update, placeholder = '') => {
    const row = el('label', 'pdf-row', label);
    const input = el('input');
    Object.assign(input, { type: 'number', name: key, min: String(min), max: String(max),
      step: String(step), value: value === 0 && min === 0 ? '0' : value || '', placeholder });
    input.addEventListener('input', () => {
      exportButton.disabled = true;
      if (!input.checkValidity()) {
        clearTimeout(timer); seq += 1;
        status.textContent = `Enter a valid ${label.toLowerCase()}.`;
        dialog.classList.remove('is-busy');
        return;
      }
      update(input.value === '' ? 0 : Number(input.value));
      changed();
    });
    row.append(input);
    return row;
  };
  const custom = el('div', 'pdf-custom-margins');
  custom.hidden = options.margins !== 'custom';
  for (const edge of SIDES) {
    custom.append(numeric(`${edge[0].toUpperCase()}${edge.slice(1)} (mm)`, `margin-${edge}`, 0, 50, 0.01,
      options.customMargins[edge], value => { options.customMargins[edge] = value; }));
  }
  const margin = select('Margins', 'margins', MARGINS);
  margin.querySelector('select').addEventListener('change', () => {
    custom.hidden = options.margins !== 'custom';
    if (custom.hidden) {
      for (const edge of SIDES) {
        options.customMargins[edge] = MARGIN_VALUES[options.margins] * 25.4;
        custom.querySelector(`[name="margin-${edge}"]`).value = options.customMargins[edge];
      }
    }
  });
  const page = el('fieldset');
  page.append(
    el('legend', null, 'Page'),
    select('Paper', 'pageSize', SIZES.map((s) => [s, s])),
    select('Orientation', 'landscape', [['false', 'Portrait'], ['true', 'Landscape']], (v) => v === 'true'),
    margin, custom,
    numeric('Scale (%)', 'scale', 50, 200, 1, options.scale, value => { options.scale = value; }),
  );
  const typography = el('fieldset');
  typography.append(el('legend', null, 'Typography'),
    select('Font', 'font', FONTS),
    numeric('Size (pt)', 'fontSize', 6, 24, 0.5, options.fontSize, value => { options.fontSize = value; }, 'Note size'),
    select('Line spacing', 'lineHeight', [[0, 'Note spacing'], [1, 'Single'], [1.25, '1.25'], [1.5, '1.5'], [1.8, '1.8'], [2, 'Double'], [2.5, '2.5']], Number),
  );
  const include = el('fieldset');
  include.append(el('legend', null, 'Include'));
  for (const [key, label] of FLAGS) {
    const row = el('label', 'pdf-check');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = Boolean(options[key]);
    box.addEventListener('change', () => { options[key] = box.checked; changed(); });
    row.append(box, el('span', null, label));
    include.append(row);
  }
  const status = el('p', 'pdf-status');
  status.setAttribute('role', 'status');
  const exportButton = button('Export…', 'primary pdf-export', () => save());
  const actions = el('div', 'pdf-actions');
  actions.append(button('Cancel', 'pdf-cancel', () => dialog.close()), exportButton);
  const done = el('div', 'pdf-done');
  done.hidden = true;
  const settings = el('div', 'pdf-settings');
  settings.append(page, typography, include);
  side.append(settings, status, done, actions);
  side.addEventListener('submit', (event) => event.preventDefault());

  const body = el('div', 'pdf-export-body');
  body.append(desk, side);
  dialog.append(head, body);
  document.body.append(dialog);

  // --- the preview: the PDF's own pages ---------------------------------------------------
  let seq = 0;
  let doc = null;
  let timer = null;
  let observer = null;
  let saving = false;
  let previewOptions = null;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { refresh(); }, DEBOUNCE_MS);
  };

  async function draw(sheet) {
    if (sheet.dataset.drawn) return;
    sheet.dataset.drawn = '1';
    const pdfPage = await sheet.doc.getPage(Number(sheet.dataset.page));
    const base = pdfPage.getViewport({ scale: 1 });
    const viewport = pdfPage.getViewport({ scale: (sheet.clientWidth * devicePixelRatio) / base.width });
    const canvas = el('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    await pdfPage.render({ canvas, viewport }).promise.catch(() => {});
    sheet.replaceChildren(canvas);
  }

  async function refresh() {
    const mine = ++seq;
    if (!side.checkValidity()) return;
    const snapshot = clean(options);
    dialog.classList.add('is-busy');
    exportButton.disabled = true;
    status.textContent = 'Typesetting…';
    try {
      await api.prefs.set({ pdfExport: snapshot });
      if (mine !== seq) return;
      const bytes = await api.pdf.preview(path, snapshot);
      if (mine !== seq) return;
      const lib = await loadPdf();
      const next = await lib.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
      if (mine !== seq) { next.destroy(); return; }
      const first = await next.getPage(1);
      if (mine !== seq) { next.destroy(); return; }
      const { width, height } = first.getViewport({ scale: 1 });
      const fresh = [];
      for (let n = 1; n <= next.numPages; n += 1) {
        const sheet = el('div', 'pdf-sheet');
        sheet.style.aspectRatio = `${width} / ${height}`;
        sheet.dataset.page = String(n);
        sheet.doc = next;
        sheet.setAttribute('aria-label', `Page ${n} of ${next.numPages}`);
        fresh.push(sheet);
      }
      // The scroll position survives a change of setting, as a fraction of the whole.
      const at = desk.scrollTop / Math.max(1, desk.scrollHeight - desk.clientHeight);
      observer?.disconnect();
      pages.replaceChildren(...fresh);
      doc?.destroy();
      doc = next;
      desk.scrollTop = at * (desk.scrollHeight - desk.clientHeight);
      observer = new IntersectionObserver((entries) => {
        for (const entry of entries) if (entry.isIntersecting) draw(entry.target);
      }, { root: desk, rootMargin: '600px 0px' });
      fresh.forEach((sheet) => observer.observe(sheet));
      const count = next.numPages;
      status.textContent = `${count} page${count === 1 ? '' : 's'} · ${snapshot.pageSize}${snapshot.landscape ? ', landscape' : ''}`;
      previewOptions = snapshot;
      exportButton.disabled = saving;
    } catch (e) {
      if (mine === seq) status.textContent = `Could not make the PDF: ${plainError(e)}`;
    } finally {
      if (mine === seq) dialog.classList.remove('is-busy');
    }
  }

  async function save() {
    if (exportButton.disabled || !previewOptions || !side.checkValidity()) return;
    saving = true;
    exportButton.disabled = true;
    for (const field of settings.querySelectorAll('input, select')) field.disabled = true;
    try {
      const result = await api.pdf.save(path, previewOptions);
      if (!result) return;
      done.replaceChildren(
        el('p', null, `Saved “${result.name}” in ${result.folder}.`),
        button(SHOW, 'pdf-link', () => api.pdf.showSaved()),
        button('Open', 'pdf-link', () => api.pdf.openSaved()),
      );
      done.hidden = false;
    } catch (e) {
      status.textContent = `Could not save the PDF: ${plainError(e)}`;
    } finally {
      saving = false;
      for (const field of settings.querySelectorAll('input, select')) field.disabled = false;
      exportButton.disabled = false;
    }
  }

  dialog.addEventListener('close', () => {
    clearTimeout(timer);
    seq += 1;
    observer?.disconnect();
    doc?.destroy();
    api.pdf.close();
    dialog.remove();
  });
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
  dialog.showModal();
  exportButton.focus();
  refresh();
  return dialog;
}
