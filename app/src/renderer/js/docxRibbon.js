/*
 * The Word editor's tools: Word's Home tab on one line of the bar, its Insert and Layout as menus.
 *
 *   ( Style▾ Font▾ Size▾ )  ( B I U Aa▾ A▾ │ • 1. │ ≡▾ ¶▾ │ Insert▾ )     (undo is ⌘Z; page setup is in ⋯)
 *
 * Where Word shows a gallery, this shows the few choices people use (colour swatches, a table grid,
 * the paper sizes); every control runs one command in docxCommands.js and is one undo step. On a
 * narrow window the groups least used step into a » menu at the line's end (officeBar.js).
 */

import { el } from './pdfLib.js';
import { iconButton } from './pdfBar.js';
import { menu } from './contextMenu.js';
import { formatCombo } from './keys.js';
import { docxCommands } from './docxCommands.js';
import { PAGES, MARGINS, pageOf } from './docxFormat.js';
import { dropdown, swatches, popover, anchorOf, menuButton } from './officeBar.js';
import { unzipSync, strFromU8 } from 'fflate';

const SVG = 'http://www.w3.org/2000/svg';
const ICONS = {
  bullets: ['M9 7h11', 'M9 12h11', 'M9 17h11', 'M5 7h.01', 'M5 12h.01', 'M5 17h.01'],
  numbers: ['M10 7h10', 'M10 12h10', 'M10 17h10', 'M4.5 5.5l1-.5v4', 'M4 15h2l-2 3h2.2'],
  outdent: ['M10 7h10', 'M10 12h10', 'M4 17h16', 'M7 9.5L4.5 12 7 14.5', 'M4 7h2'],
  indent: ['M10 7h10', 'M10 12h10', 'M4 17h16', 'M4.5 9.5L7 12l-2.5 2.5', 'M4 7h2'],
  left: ['M4 6h16', 'M4 10h10', 'M4 14h16', 'M4 18h10'],
  center: ['M4 6h16', 'M7 10h10', 'M4 14h16', 'M7 18h10'],
  right: ['M4 6h16', 'M10 10h10', 'M4 14h16', 'M10 18h10'],
  both: ['M4 6h16', 'M4 10h16', 'M4 14h16', 'M4 18h16'],
  spacing: ['M11 6h9', 'M11 12h9', 'M11 18h9', 'M5 8l2-2.5L9 8', 'M5 16l2 2.5L9 16', 'M7 5.5v13'],
  clear: ['M6 5h11', 'M11.5 5L9 19', 'M14 14l5 5', 'M19 14l-5 5'],
  table: ['M4 5h16v14H4z', 'M4 10h16', 'M4 14.5h16', 'M9.5 5v14', 'M14.5 5v14'],
  image: ['M4 5h16v14H4z', 'M4 16l5-5 4 4 2-2 5 5', 'M15.5 9.5h.01'],
  link: ['M10.5 13.5a4 4 0 0 0 5.7 0l2.3-2.3a4 4 0 0 0-5.7-5.7l-1.3 1.3', 'M13.5 10.5a4 4 0 0 0-5.7 0l-2.3 2.3a4 4 0 0 0 5.7 5.7l1.3-1.3'],
  page: ['M6 3.5h8l4 4v13H6z', 'M14 3.5v4h4'],
  pagebreak: ['M6 3.5h12v6H6z', 'M6 14.5h12v6H6z', 'M3 12h2', 'M7 12h2', 'M11 12h2', 'M15 12h2', 'M19 12h2'],
};
function glyph(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'tb-icon');
  for (const d of ICONS[name]) { const path = document.createElementNS(SVG, 'path'); path.setAttribute('d', d); svg.append(path); }
  return svg;
}

export const FONTS = ['Calibri', 'Aptos', 'Arial', 'Helvetica', 'Georgia', 'Times New Roman', 'Garamond', 'Cambria', 'Palatino', 'Verdana', 'Courier New'];
const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 60, 72];
const COLORS = ['000000', '404040', '7F7F7F', 'C00000', 'FF0000', 'FFC000', 'FFFF00', '92D050', '00B050', '00B0F0', '0070C0', '002060', '7030A0'];
const HIGHLIGHTS = { yellow: '#FFFF00', green: '#00FF00', cyan: '#00FFFF', magenta: '#FF00FF', red: '#FF0000', blue: '#0000FF', lightGray: '#C0C0C0', darkYellow: '#808000' };

export function docxRibbon(ctx) {
  const cmd = docxCommands(ctx);
  ctx.commands = cmd;
  const key = (combo) => formatCombo(combo, ctx.api.platform);
  const row = el('div', 'office-tools');
  row.setAttribute('role', 'toolbar');
  row.setAttribute('aria-label', 'Formatting');
  /** A group of tools on the one line, a hairline before it; '|' inside a group is a hairline too. */
  const group = (...nodes) => {
    if (row.childElementCount) row.append(el('span', 'tb-sep docx-sep'));
    let g = el('div', 'docx-group');
    row.append(g);
    for (const node of nodes) {
      if (node !== '|') { g.append(node); continue; }
      row.append(el('span', 'tb-sep docx-sep'));
      g = el('div', 'docx-group');
      row.append(g);
    }
    return g;
  };
  // Pressing a control must not take the selection from the page before the click lands.
  const keep = (b) => { b.addEventListener('mousedown', (e) => { if (e.target.localName !== 'select') e.preventDefault(); }); return b; };
  const button = (label, title, run, cls = '') => {
    const b = keep(el('button', `tb-button pdf-tb docx-mark ${cls}`.trim()));
    b.type = 'button'; b.title = title; b.setAttribute('aria-label', title.split(' — ')[0]);
    if (ICONS[label]) b.append(glyph(label)); else b.textContent = label;
    b.addEventListener('click', run);
    return b;
  };
  const near = (event) => { const r = anchorOf(event.currentTarget).getBoundingClientRect(); return [r.left, r.bottom + 4]; };
  // One line, in Word's order: history · style, font, size · marks · colour · lists · alignment · insert, page.
  // What is used less (sub/superscript, case, grow/shrink, the four alignments) sits one click away in a menu; its keys still work.
  // Integra's own dropdowns (officeBar.js): a style shown at its size, a font in its face, sizes.
  let styleList = [], defaultStyle = null;
  const STYLE_LOOK = { Title: { fontSize: '19px' }, Subtitle: { fontSize: '15px', color: 'var(--muted)' }, Heading1: { fontSize: '17px', fontWeight: '600' }, Heading2: { fontSize: '15px', fontWeight: '600' }, Heading3: { fontSize: '14px', fontWeight: '600' }, Quote: { fontStyle: 'italic' } };
  const style = dropdown({ cls: 'docx-style', title: 'Paragraph style', placeholder: 'Normal',
    items: () => styleList.map((st) => ({ label: st.name, value: st.id === defaultStyle ? '' : st.id, style: STYLE_LOOK[st.id] || {} })),
    pick: (v) => ctx.editing.setStyle(v || null) });
  const font = dropdown({ cls: 'docx-font', title: 'Font', placeholder: 'Font',
    items: () => FONTS.map((f) => ({ label: f, value: f, style: { fontFamily: `"${f}"`, fontSize: '15px' } })),
    pick: (v) => cmd.format({ font: v }) });
  const size = dropdown({ cls: 'docx-size', title: 'Font size', placeholder: '—',
    items: () => SIZES.map((n) => ({ label: String(n), value: String(n) })),
    pick: (v) => cmd.format({ size: Number(v) }) });
  const pt = () => Number(size.value) || 11;
  const mark = (label, title, which, combo) => button(label, `${title} — ${key(combo)}`, () => ctx.editing.toggle(which), `docx-${which}`);
  group(style.el, font.el, size.el).dataset.priority = '5';
  const marksGroup = group(mark('B', 'Bold', 'bold', 'ctrl+b'), mark('I', 'Italic', 'italic', 'ctrl+i'), mark('U', 'Underline', 'underline', 'ctrl+u'),
    button('Aa', 'More text formatting', (event) => {
      const [x, y] = near(event);
      menu(x, y, [
        { label: 'Strikethrough', key: key('ctrl+shift+x'), checked: ctx.editing.marked('strike'), run: () => ctx.editing.toggle('strike') },
        { label: 'Superscript', checked: ctx.vert === 'superscript', run: () => cmd.format({ vertAlign: ctx.vert === 'superscript' ? null : 'superscript' }) },
        { label: 'Subscript', checked: ctx.vert === 'subscript', run: () => cmd.format({ vertAlign: ctx.vert === 'subscript' ? null : 'subscript' }) }, '-',
        { label: 'Larger', key: key('ctrl+shift+.'), run: () => cmd.format({ grow: 1, base: pt() }) },
        { label: 'Smaller', key: key('ctrl+shift+,'), run: () => cmd.format({ grow: -1, base: pt() }) }, '-',
        ...[['Sentence case.', 'sentence'], ['lowercase', 'lower'], ['UPPERCASE', 'upper'], ['Capitalize Each Word', 'title']].map(([label, how]) => ({ label, run: () => cmd.changeCase(how) })), '-',
        { label: 'Clear formatting', run: () => cmd.clear() },
      ]);
    }, 'docx-more-text'));
  // Text colour and highlight in one panel of swatches (officeBar.js), at the end of the marks.
  marksGroup.append(button('A', 'Text colour and highlight', (event) => swatches(event.currentTarget, [
    { title: 'Text colour', none: 'Automatic', colours: COLORS.map((c) => [c, `#${c}`, `#${c}`]), pick: (c) => cmd.format({ color: c }) },
    { title: 'Highlight', none: 'None', colours: Object.entries(HIGHLIGHTS).map(([name, css]) => [name, css, name.replace(/([A-Z])/g, ' $1').toLowerCase()]), pick: (h) => cmd.format({ highlight: h }) },
  ]), 'docx-color'));
  marksGroup.dataset.priority = '4';
  group(button('bullets', 'Bullets', () => cmd.list('bullet'), 'docx-bullets'), button('numbers', 'Numbering', () => cmd.list('number'), 'docx-numbers')).dataset.join = '';
  const ALIGNS = [['left', 'Align left', 'ctrl+l'], ['center', 'Centre', 'ctrl+e'], ['right', 'Align right', 'ctrl+r'], ['both', 'Justify', 'ctrl+j']];
  const alignButton = button('left', 'Alignment', (event) => {
    const [x, y] = near(event);
    menu(x, y, ALIGNS.map(([how, label, combo]) => ({ label, key: key(combo), checked: ctx.align === how, run: () => cmd.align(how) })));
  }, 'docx-align');
  group(alignButton,
    button('spacing', 'Paragraph: spacing and indent', (event) => {
      const [x, y] = near(event);
      menu(x, y, [...[1, 1.15, 1.5, 2].map((k) => ({ label: `Line spacing ${k}`, run: () => cmd.lineSpacing(k) })), '-',
        { label: 'Add space after paragraph', run: () => cmd.spaceAfter(8) }, { label: 'Remove space after paragraph', run: () => cmd.spaceAfter(0) }, '-',
        { label: 'Increase indent', key: '⇥', run: () => cmd.indent(1) }, { label: 'Decrease indent', key: '⇧⇥', run: () => cmd.indent(-1) }]);
    })).dataset.join = '';

  // --- insert and page -------------------------------------------------------------------------------------
  const filePick = el('input');
  filePick.type = 'file';
  filePick.accept = 'image/png,image/jpeg,image/gif';
  filePick.addEventListener('change', () => { const f = filePick.files[0]; filePick.value = ''; if (f) { ctx.editing.restore(ctx.keptSelection); cmd.picture(f); } });
  // Text from another file, as Word's Insert ▸ Text from File: a document's paragraphs, or a text or Markdown file.
  const textPick = el('input');
  textPick.type = 'file';
  textPick.accept = '.docx,.txt,.md,.markdown,text/plain';
  textPick.addEventListener('change', async () => {
    const f = textPick.files[0]; textPick.value = '';
    if (!f) return;
    try { ctx.editing.restore(ctx.keptSelection); ctx.editing.typeText(await textOfFile(f)); }
    catch { ctx.setStatus(`${f.name} couldn't be read`); }
  });
  const at = (run) => () => { ctx.editing.restore(ctx.keptSelection); run(); };
  const insertButton = menuButton({ label: 'Insert', title: 'Insert a picture, table, link, text or break', cls: 'docx-insert', items: (anchor) => {
    ctx.keptSelection = ctx.editing.selection();
    const today = new Date();
    return [
      { label: 'Picture…', run: () => filePick.click() },
      { label: 'Table…', run: () => tableGrid(anchor, (r, c) => { ctx.editing.restore(ctx.keptSelection); cmd.table(r, c); }) },
      { label: 'Link…', key: key('ctrl+k'), run: () => askLink(anchor) },
      '-',
      { label: 'Text from file…', run: () => textPick.click() },
      { label: 'Date', run: at(() => ctx.editing.typeText(today.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }))) },
      { label: 'Date and time', run: at(() => ctx.editing.typeText(today.toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' }))) },
      '-',
      { label: 'Page break', key: key('ctrl+enter'), run: at(() => cmd.pageBreak()) },
    ];
  } });
  const linkButton = insertButton;
  const insertGroup = group(insertButton);
  insertGroup.dataset.priority = '0';
  insertGroup.dataset.join = '';
  /** Page setup, for the bar's ⋯ menu (docxBar.js). */
  const pageItems = () => {
    const now = pageOf(ctx.state.doc);
    return [
      { label: 'Portrait', checked: !now.landscape, run: () => cmd.page({ landscape: false }) },
      { label: 'Landscape', checked: now.landscape, run: () => cmd.page({ landscape: true }) }, '-',
      ...Object.keys(PAGES).map((name) => ({ label: name, checked: Math.min(now.w, now.h) === Math.min(...PAGES[name]) && Math.max(now.w, now.h) === Math.max(...PAGES[name]), run: () => cmd.page({ size: name }) })), '-',
      ...Object.keys(MARGINS).map((name) => ({ label: `${name} margins`, checked: now.left === MARGINS[name][1] && now.top === MARGINS[name][0], run: () => cmd.page({ margins: name }) })),
    ];
  };

  function tableGrid(anchor, pick) {
    ctx.keptSelection = ctx.editing.selection();
    const grid = el('div', 'docx-grid');
    const label = el('div', 'docx-grid-label', 'Insert table');
    const cells = [];
    for (let r = 1; r <= 8; r += 1) for (let c = 1; c <= 10; c += 1) {
      const cell = el('button', 'docx-grid-cell');
      cell.type = 'button';
      cell.addEventListener('mouseenter', () => { for (const x of cells) x.el.classList.toggle('is-on', x.r <= r && x.c <= c); label.textContent = `${c} × ${r} table`; });
      cell.addEventListener('click', () => { pop.close(); pick(r, c); });
      cells.push({ el: cell, r, c });
      grid.append(cell);
    }
    const box = el('div'); box.append(label, grid);
    const pop = popover(anchor, box, 'is-table');
  }
  function askLink(anchor) {
    ctx.keptSelection = ctx.editing.selection();
    const field = el('input', 'docx-link-field');
    field.type = 'url';
    field.placeholder = 'https://…';
    field.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') pop.close();
      if (e.key !== 'Enter') return;
      const url = field.value.trim();
      if (!/^(https?:\/\/|mailto:)/i.test(url)) { ctx.setStatus('A link needs a web (https://) or mail (mailto:) address'); return; }
      pop.close();
      ctx.editing.restore(ctx.keptSelection);
      cmd.link(url);
    });
    const pop = popover(anchor, field, 'is-link');
    field.focus();
  }

  // Word's keys for what is here, inside the page.
  ctx.page.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    const run = { l: () => cmd.align('left'), e: () => cmd.align('center'), r: () => cmd.align('right'), j: () => cmd.align('both'), k: () => askLink(linkButton) }[k];
    let action = !e.shiftKey && run;
    if (e.shiftKey && (e.key === '>' || e.key === '.')) action = () => cmd.format({ grow: 1, base: pt() });
    if (e.shiftKey && (e.key === '<' || e.key === ',')) action = () => cmd.format({ grow: -1, base: pt() });
    if (e.shiftKey && k === 'x') action = () => ctx.editing.toggle('strike');
    if (e.key === 'Enter' && !e.shiftKey) action = () => cmd.pageBreak();
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    action();
  });

  return {
    row,
    pageItems,
    /** The document's paragraph styles, for the style dropdown (docxModel readStyles). */
    styles(list, defaultId) { styleList = list.some((st) => st.id === defaultId) ? list : [{ id: defaultId || '', name: 'Normal' }, ...list]; defaultStyle = defaultId; },
    /** The style the selection is in; null for the document's default. */
    showStyle(id) { const st = styleList.find((x) => x.id === id) || (id ? { name: id } : styleList.find((x) => x.id === defaultStyle)); style.set(id || '', st?.name || 'Normal', STYLE_LOOK[id] ? { fontWeight: STYLE_LOOK[id].fontWeight || '', fontStyle: STYLE_LOOK[id].fontStyle || '' } : {}); },
    /** The controls following the selection: font, size, marks, alignment, list. */
    follow(el) {
      if (!el) return;
      const css = getComputedStyle(el);
      // An empty paragraph has no run to read: its font would be the page's, not the document's.
      const empty = !el.closest('p')?.textContent;
      const family = empty ? '' : css.fontFamily.split(',')[0].replace(/["']/g, '').trim();
      font.set(family, family || 'Font', family ? { fontFamily: `"${family}"` } : {});
      const points = empty ? '' : String(Math.round(parseFloat(css.fontSize) * 0.75 * 2) / 2);
      size.set(points, points || '—');
      let vert = null;
      for (let n = el; n && n.localName !== 'p'; n = n.parentElement) { const v = getComputedStyle(n).verticalAlign; if (v === 'super' || v === 'sub') { vert = v === 'super' ? 'superscript' : 'subscript'; break; } }
      ctx.vert = vert;
      const p = el.closest('p');
      const align = p ? getComputedStyle(p).textAlign : 'start';
      ctx.align = align === 'justify' ? 'both' : align === 'center' ? 'center' : align === 'right' || align === 'end' ? 'right' : 'left';
      alignButton.replaceChildren(glyph(ctx.align));
      alignButton.classList.toggle('is-on', ctx.align !== 'left');
      const list = cmd.listAt();
      row.querySelector('.docx-bullets').classList.toggle('is-on', list === 'bullet');
      row.querySelector('.docx-numbers').classList.toggle('is-on', list === 'number');
    },
  };
}

/** The text of a file to insert: a Word document's paragraphs (its tabs and line breaks kept), or the file as text. */
async function textOfFile(file) {
  if (!/\.docx$/i.test(file.name)) return (await file.text()).replace(/\n+$/, '');
  const xml = strFromU8(unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: (f) => f.name === 'word/document.xml' })['word/document.xml']);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const W = doc.documentElement.namespaceURI;
  return [...doc.getElementsByTagNameNS(W, 'p')].map((p) => [...p.getElementsByTagNameNS(W, '*')]
    .map((n) => (n.localName === 't' ? n.textContent : n.localName === 'tab' ? '\t' : n.localName === 'br' ? '\n' : '')).join('')).join('\n');
}
