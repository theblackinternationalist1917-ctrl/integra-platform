/*
 * The presentation editor's bar, in the Word editor's style (docx.css): one line, grey, hairlines,
 * what is on in the Goals view's gold.
 *
 *   12 slides   ↶ ↷ │ +▾ │ T ▣ ◇▾ │ ◐▾ ◇▾ │ (selected:) Aa▾ − 54 + │ B I U A▾ │ ≡ ≡ ≡ ⤒▾ • │ ⧉▾ ⧉ 🗑    ▶ Present  ⋯
 *
 * The tools after the deck's own are about what is selected: a text box's face, size and colour; a shape's fill and
 * line; for anything, its place in the stack and on the slide, copying and deleting.
 */

import { el } from './pdfLib.js';
import { iconButton } from './pdfBar.js';
import { menu } from './contextMenu.js';
import { formatCombo } from './keys.js';
import { THEMES, LAYOUTS, W, H } from './deckModel.js';
import { fitLine, swatches, anchorOf, menuButton } from './officeBar.js';
import { deckInsert } from './deckInsert.js';
import { exportButton } from './officeExport.js';
import { deckPage, deckCopies } from './deckExport.js';

const SVG = 'http://www.w3.org/2000/svg';
const ICONS = {
  slide: ['M4 6h16v12H4z', 'M12 9v6', 'M9 12h6'],
  text: ['M5 6V4.5h14V6', 'M12 4.5V19', 'M9 19h6'],
  image: ['M4 5h16v14H4z', 'M4 16l5-5 4 4 2-2 5 5', 'M15.5 9.5h.01'],
  shape: ['M4 13h8v7H4z', 'M17 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8z'],
  theme: ['M12 3a9 9 0 1 0 0 18c1.2 0 1.6-1 1-2-.7-1.2.2-2.5 1.5-2.5H17a4 4 0 0 0 4-4C21 7 17 3 12 3z', 'M7.5 11h.01', 'M10 7h.01', 'M15 7.5h.01'],
  fill: ['M5 13l7-7 6 6-7 7z', 'M18.5 15.5c0 1 .7 2 1.5 2s1.5-1 1.5-2-1.5-3-1.5-3-1.5 2-1.5 3z'],
  left: ['M4 6h16', 'M4 10h10', 'M4 14h16', 'M4 18h10'],
  center: ['M4 6h16', 'M7 10h10', 'M4 14h16', 'M7 18h10'],
  right: ['M4 6h16', 'M10 10h10', 'M4 14h16', 'M10 18h10'],
  valign: ['M4 4h16', 'M4 20h16', 'M12 7v10', 'M9 14l3 3 3-3'],
  bullets: ['M9 7h11', 'M9 12h11', 'M9 17h11', 'M5 7h.01', 'M5 12h.01', 'M5 17h.01'],
  arrange: ['M4 4h10v10H4z', 'M10 10h10v10H10z'],
  copy: ['M8 8h11v11H8z', 'M5 15V5h10'],
  trash: ['M5 7h14', 'M10 7V4.5h4V7', 'M7 7l1 12.5h8L17 7'],
  play: ['M8 5l11 7-11 7z'],
};
function glyph(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'tb-icon');
  for (const d of ICONS[name]) { const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', d); svg.append(p); }
  return svg;
}
const PALETTE = ['#1d1d1f', '#6b6b6b', '#ffffff', '#c8102e', '#a8423b', '#cdac6a', '#8f7038', '#d8c79f', '#2f6fd6', '#7fb3d5', '#3c8d5a', '#7030a0'];

export function deckBar(ctx, { top }) {
  const key = (combo) => formatCombo(combo, ctx.api.platform);
  const near = (event) => { const r = anchorOf(event.currentTarget).getBoundingClientRect(); return [r.left, r.bottom + 4]; };
  const button = (icon, title, run, cls = '', label) => {
    const b = el('button', `tb-button pdf-tb docx-mark ${cls}`.trim());
    b.type = 'button'; b.title = title; b.setAttribute('aria-label', title.split(' — ')[0]);
    if (ICONS[icon]) b.append(glyph(icon)); else b.textContent = icon;
    if (label) { b.append(el('span', 'deck-label', label)); b.classList.add('has-label'); }
    // Pressing a button must not take the focus from the text being written.
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', run);
    return b;
  };
  /** Colours as swatches: the theme's own first, then the palette; `none` names the choice of no colour. */
  const colours = (event, run, none, title = 'Colour') => {
    const t = THEMES[ctx.deck.theme];
    const list = [...new Set([t.text, t.accent, t.muted, t.bg, ...PALETTE])];
    swatches(event.currentTarget, [{ title, none, colours: list.map((c) => [c, c, c]), pick: run }]);
  };

  // --- the top bar: name, slide count, present ---------------------------------------------------------
  const left = el('div', 'pdf-bar-left');
  const stripToggle = iconButton('sidebar', 'Slides', () => ctx.toggleStrip());
  stripToggle.setAttribute('aria-expanded', 'true');
  const name = el('div', 'pdf-name');
  const count = el('span', 'docx-words');
  left.append(stripToggle, name, count);
  const right = el('div', 'pdf-bar-right');
  const present = button('play', `Present — ${key('ctrl+shift+enter')}`, () => ctx.present(), 'deck-present', 'Present');
  const exporter = exportButton(ctx, { page: async () => deckPage(ctx), copies: deckCopies(ctx) });
  right.append(present, exporter.el, iconButton('more', 'More', async (event) => {
    const [x, y] = near(event);
    const kept = ctx.path ? await ctx.api.slidesFile.original(ctx.path).catch(() => null) : null;
    menu(x, y, [
      { label: 'Present from the start', run: () => ctx.present(0) },
      '-',
      ...exporter.more(x, y),
      '-',
      { label: 'Revert to original', disabled: !kept || !ctx.writable, run: () => ctx.reader.revert() },
      { label: ctx.api.platform === 'darwin' ? 'Reveal in Finder' : 'Reveal in file manager', run: () => ctx.api.vault.reveal(ctx.path) },
    ]);
  }));
  top.append(left, right);

  // --- the tools -------------------------------------------------------------------------------------------
  // One line between the bar's ends: the deck's tools, then (when something is selected) the selection's.
  const tools = el('div', 'office-tools deck-tools');
  top.classList.add('office-bar');
  top.insertBefore(tools, right);
  const tidy = fitLine(tools, { info: count });
  const line = tools;
  const group = (_, ...nodes) => {
    if (line.childElementCount) line.append(el('span', 'tb-sep docx-sep'));
    const g = el('div', 'docx-group');
    for (const n of nodes) g.append(n === '|' ? el('span', 'tb-sep docx-sep') : n);
    line.append(g);
    return g;
  };
  /** A group sharing the pill of the one shown before it (officeBar.js). */
  const joined = (...args) => { const g = group(...args); g.dataset.join = ''; return g; };
  const picker = el('input');
  picker.type = 'file';
  picker.accept = 'image/png,image/jpeg,image/gif,image/webp';
  picker.addEventListener('change', async () => { const f = picker.files[0]; picker.value = ''; if (f) await ctx.addPicture(f); });

  const deckTools = [];
  deckTools.push(group(0, button('slide', 'New slide', (event) => {
    const [x, y] = near(event);
    menu(x, y, Object.entries(LAYOUTS).map(([id, l]) => ({ label: l.name, run: () => ctx.addSlide(id) })));
  })));
  deckTools.push(joined(0,
    button('text', 'Text box', () => ctx.addText()),
    button('image', 'Picture', () => picker.click()),
    button('shape', 'Shape', (event) => {
      const [x, y] = near(event);
      menu(x, y, [['Rectangle', 'rect', 0], ['Rounded rectangle', 'rect', 24], ['Circle', 'ellipse', 0], ['Line', 'line', 0]].map(([label, shape, radius]) => ({ label, run: () => ctx.addShape(shape, radius) })));
    })));
  deckTools.push(joined(0,
    button('theme', 'Theme', (event) => {
      const [x, y] = near(event);
      menu(x, y, Object.entries(THEMES).map(([id, t]) => ({ label: t.name, checked: ctx.deck.theme === id, run: () => ctx.change(() => { ctx.deck.theme = id; }) })));
    }),
    button('fill', 'Slide background', (event) => colours(event, (c) => ctx.change(() => { ctx.slide().background = c; }), "Theme's", 'Slide background'))));

  // Insert, as Google Slides': every kind of thing a slide holds, the layouts, and slides from another file.
  deckTools.push(joined(0, menuButton({ label: 'Insert', title: 'Insert a text box, picture, shape or slides', cls: 'deck-insert', items: deckInsert(ctx, { picker }) })));

  // --- the second row: what is selected -------------------------------------------------------------------
  const ofSelected = () => [...ctx.selected].map((id) => ctx.slide().elements.find((e) => e.id === id)).filter(Boolean);
  const each = (fn, merge) => {
    ctx.change(() => { for (const e of ofSelected()) fn(e); }, merge ? { merge } : {});
    // A box in the middle of being written is not redrawn by the slide, so what the ribbon changed
    // reaches it here (deckCanvas.refreshEditing); a drawn box was already repainted by `change`.
    for (const e of ofSelected()) if (e.type === 'text') ctx.canvas.refreshEditing?.();
  };
  const texts = () => ofSelected().filter((e) => e.type === 'text');
  const sizeBox = el('span', 'deck-size');
  const textTools = joined(1,
    button('Aa', 'Text style', (event) => {
      const [x, y] = near(event);
      menu(x, y, [['Title', 'title', 54], ['Subtitle', 'subtitle', 28], ['Body', 'body', 26]].map(([label, role, size]) => ({ label, run: () => each((e) => { if (e.type === 'text') Object.assign(e, { role, size, bullets: role === 'body' && e.bullets }); }) })));
    }, 'deck-role'),
    button('−', 'Smaller text', () => each((e) => { if (e.type === 'text') e.size = Math.max(8, Math.round(e.size / 1.1)); }, 'size')),
    sizeBox,
    button('+', 'Larger text', () => each((e) => { if (e.type === 'text') e.size = Math.min(300, Math.round(e.size * 1.1)); }, 'size')), '|',
    ...[['B', 'Bold', 'b', 'bold'], ['I', 'Italic', 'i', 'italic'], ['U', 'Underline', 'u', 'underline']].map(([label, title, k, command]) =>
      button(label, `${title} — ${key(`ctrl+${k}`)}`, () => { if (!ctx.writeCommand(command)) each((e) => { if (e.type !== 'text') return; const on = !e.paras.every((p) => p.runs.every((r) => r[k])); for (const p of e.paras) for (const r of p.runs) { if (on) r[k] = true; else delete r[k]; } }); }, `docx-${{ b: 'bold', i: 'italic', u: 'underline' }[k]}`)),
    button('A', 'Text colour', (event) => colours(event, (c) => { if (!ctx.writeCommand('foreColor', c || THEMES[ctx.deck.theme].text)) each((e) => { if (e.type === 'text') { e.color = c; for (const p of e.paras) for (const r of p.runs) delete r.color; } }); }, "Theme's", 'Text colour'), 'docx-color'), '|',
    button('left', 'Alignment', (event) => {
      const [x, y] = near(event);
      const now = texts()[0]?.align;
      menu(x, y, [['Left', 'left'], ['Centre', 'center'], ['Right', 'right']].map(([label, how]) => ({ label, checked: now === how, run: () => each((e) => { if (e.type === 'text') e.align = how; }) })));
    }, 'deck-align'),
    button('valign', 'Vertical position', (event) => {
      const [x, y] = near(event);
      menu(x, y, [['Top', 'top'], ['Middle', 'middle'], ['Bottom', 'bottom']].map(([label, v]) => ({ label, run: () => each((e) => { if (e.type === 'text') e.valign = v; }) })));
    }),
    button('bullets', 'Bullets', () => each((e) => { if (e.type === 'text') e.bullets = !texts().every((t) => t.bullets); }), 'deck-bullets'));
  const shapeTools = joined(1,
    button('fill', 'Fill', (event) => colours(event, (c) => each((e) => { if (e.type === 'shape') e.fill = c; }), "Theme's", 'Fill')),
    button('□', 'Outline', (event) => colours(event, (c) => each((e) => { if (e.type === 'shape') e.stroke = c; }), 'None', 'Outline')));
  const anyTools = joined(1,
    button('arrange', 'Arrange', (event) => {
      const [x, y] = near(event);
      const move = (fn) => ctx.change(() => { const list = ctx.slide().elements; const ids = ctx.selected; const picked = list.filter((e) => ids.has(e.id)); const rest = list.filter((e) => !ids.has(e.id)); ctx.slide().elements = fn(rest, picked, list); });
      const step = (dir) => (rest, picked, list) => { const out = [...list]; for (const p of dir > 0 ? [...picked].reverse() : picked) { const i = out.indexOf(p), j = Math.max(0, Math.min(out.length - 1, i + dir)); out.splice(i, 1); out.splice(j, 0, p); } return out; };
      const align = (fn) => each((e) => fn(e));
      menu(x, y, [
        { label: 'Bring to front', run: () => move((rest, picked) => [...rest, ...picked]) },
        { label: 'Bring forward', run: () => move(step(1)) },
        { label: 'Send backward', run: () => move(step(-1)) },
        { label: 'Send to back', run: () => move((rest, picked) => [...picked, ...rest]) },
        '-',
        { label: 'Centre on the slide', run: () => align((e) => { e.x = Math.round((W - e.w) / 2); e.y = Math.round((H - e.h) / 2); }) },
        { label: 'Centre across', run: () => align((e) => { e.x = Math.round((W - e.w) / 2); }) },
        { label: 'Centre up and down', run: () => align((e) => { e.y = Math.round((H - e.h) / 2); }) },
      ]);
    }),
    button('copy', `Duplicate — ${key('ctrl+d')}`, () => ctx.canvas.duplicate([...ctx.selected])),
    button('trash', 'Delete — ⌫', () => ctx.change(() => { const s = ctx.slide(); s.elements = s.elements.filter((e) => !ctx.selected.has(e.id)); ctx.selected.clear(); })));

  const nextShown = (sep) => { for (let n = sep.nextElementSibling; n; n = n.nextElementSibling) if (n.classList.contains('docx-group')) return !n.hidden; return false; };
  return {
    sidebarShown(on) {
      stripToggle.classList.toggle('is-on', on);
      stripToggle.setAttribute('aria-expanded', String(on));
      stripToggle.title = on ? 'Hide slides' : 'Show slides';
      stripToggle.setAttribute('aria-label', stripToggle.title);
    },
    setName(path) { name.textContent = (path || '').split('/').pop(); name.title = path || ''; },
    setWritable(on) { tools.hidden = !on; },
    /** The bar following the deck and the selection. */
    follow() {
      const n = ctx.deck?.slides.length || 0;
      count.textContent = n ? `${n} slide${n === 1 ? '' : 's'}` : '';
      const picked = ctx.deck ? ofSelected() : [];
      const t = picked.filter((e) => e.type === 'text');
      // As in Canva: with something selected the bar is about it; with nothing, about the deck.
      for (const g of deckTools) g.hidden = Boolean(picked.length);
      requestAnimationFrame(tidy);
      textTools.hidden = !t.length;
      shapeTools.hidden = !picked.some((e) => e.type === 'shape');
      anyTools.hidden = !picked.length;
      // A separator only between groups that show.
      let seen = false;
      for (const c of line.children) {
        if (c.classList.contains('docx-group')) { if (!c.hidden) seen = true; continue; }
        if (c.classList.contains('docx-sep')) c.hidden = !seen || !nextShown(c);
      }
      if (t.length) {
        sizeBox.textContent = String(t[0].size);
        const align = line.querySelector('.deck-align');
        align.replaceChildren(glyph(t[0].align));
        line.querySelector('.deck-bullets').classList.toggle('is-on', t.every((e) => e.bullets));
        line.querySelector('.deck-role').title = `Text style — ${{ title: 'Title', subtitle: 'Subtitle', body: 'Body' }[t[0].role]}`;
      }
    },
  };
}
