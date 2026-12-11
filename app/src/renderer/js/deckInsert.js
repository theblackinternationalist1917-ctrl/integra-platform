/*
 * The slide editor's Insert menu, as Google Slides' and PowerPoint's: a text box, a picture, each
 * shape, a new slide from a layout, and slides from another file — another presentation's slides, or a
 * note's (split on `---` as Integra presents a note: a heading becomes the title, the rest the body).
 */

import { LAYOUTS, textBox, newId, clean, copyOf } from './deckModel.js';
import { splitSlides } from './slidesSplit.js';

/** A note's slides as deck slides: the first heading the title, the other lines the body, its notes kept. */
export function noteSlides(text) {
  return splitSlides(text).map(({ body, notes }) => {
    const lines = body.split('\n');
    const at = lines.findIndex((l) => /^#{1,6}\s/.test(l));
    const title = at >= 0 ? lines[at].replace(/^#+\s*/, '').trim() : '';
    const rest = lines.filter((_, i) => i !== at).map((l) => l.replace(/^\s*(?:[-*+]|\d+\.)\s+/, '').replace(/\*\*|__|`/g, '').trim()).filter(Boolean);
    const elements = [];
    if (title) elements.push(textBox('title', 80, 50, 1120, 100, { valign: 'bottom', paras: [{ runs: [{ text: title }] }] }));
    if (rest.length) elements.push(textBox('body', 80, title ? 175 : 80, 1120, title ? 480 : 560, { paras: rest.map((text) => ({ runs: [{ text }] })) }));
    return { id: newId(), background: null, notes: notes || '', elements };
  });
}

export function deckInsert(ctx, { picker }) {
  const filePick = document.createElement('input');
  filePick.type = 'file';
  filePick.accept = '.slides,.md,.markdown,.txt';
  filePick.addEventListener('change', async () => {
    const f = filePick.files[0]; filePick.value = '';
    if (!f) return;
    let slides;
    try {
      const text = await f.text();
      slides = /\.slides$/i.test(f.name) ? clean(JSON.parse(text)).slides.map(copyOf) : noteSlides(text);
    } catch (error) { ctx.setStatus(`${f.name} couldn't be read — ${error.message}`); return; }
    // Pictures come along only if they are in this vault.
    for (const s of slides) {
      const kept = [];
      for (const e of s.elements) if (e.type !== 'image' || await ctx.api.office.picture(e.src)) kept.push(e);
      s.elements = kept;
    }
    if (!slides.length) { ctx.setStatus(`${f.name} has no slides`); return; }
    ctx.change(() => { ctx.deck.slides.splice(ctx.at + 1, 0, ...slides); ctx.at += 1; });
    ctx.setStatus(`Added ${slides.length} slide${slides.length === 1 ? '' : 's'} from ${f.name}`);
  });
  const SHAPES = [['Rectangle', 'rect', 0], ['Rounded rectangle', 'rect', 24], ['Circle', 'ellipse', 0], ['Line', 'line', 0]];
  return () => [
    { label: 'Text box', run: () => ctx.addText() },
    { label: 'Picture…', run: () => picker.click() },
    '-',
    ...SHAPES.map(([label, shape, radius]) => ({ label, run: () => ctx.addShape(shape, radius) })),
    '-',
    ...Object.entries(LAYOUTS).map(([id, l]) => ({ label: `New slide: ${l.name}`, run: () => ctx.addSlide(id) })),
    '-',
    { label: 'Slides from file…', run: () => filePick.click() },
  ];
}
