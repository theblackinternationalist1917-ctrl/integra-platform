/*
 * The filmstrip down the left: every slide small, the one being edited marked. Click to go to a
 * slide, drag to reorder, right-click for New, Duplicate, Delete and moving; with the strip in
 * focus ↑ ↓ move between slides, ⌫ deletes one and ⌘D duplicates it, as in Google Slides.
 */

import { slideNode } from './deckRender.js';
import { copyOf, newSlide, LAYOUTS } from './deckModel.js';
import { menu } from './contextMenu.js';

const THUMB = 0.14;
import { el } from './dom.js';

export function deckStrip(host, ctx) {
  const strip = el('nav', 'deck-strip');
  strip.tabIndex = 0;
  strip.setAttribute('aria-label', 'Slides');
  const list = el('div', 'deck-strip-list');
  const add = el('button', 'deck-strip-add', '+ New slide');
  add.type = 'button';
  add.addEventListener('click', () => ctx.addSlide('content'));
  strip.append(list, add);
  host.append(strip);

  let dragging = null;
  function draw() {
    const deck = ctx.deck;
    if (!deck) { list.replaceChildren(); return; }
    list.replaceChildren(...deck.slides.map((slide, i) => {
      const item = el('div', `deck-thumb${i === ctx.at ? ' is-on' : ''}`);
      item.draggable = ctx.writable;
      item.dataset.index = String(i);
      const box = el('div', 'deck-thumb-box');
      const node = slideNode(slide, deck);
      node.style.transform = `scale(${THUMB})`;
      box.append(node);
      item.append(el('span', 'deck-thumb-number', String(i + 1)), box);
      item.addEventListener('click', () => ctx.go(i));
      item.addEventListener('contextmenu', (event) => { event.preventDefault(); ctx.go(i); slideMenu(event.clientX, event.clientY, i); });
      item.addEventListener('dragstart', (event) => { dragging = i; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', ''); });
      item.addEventListener('dragover', (event) => {
        if (dragging == null) return;
        event.preventDefault();
        const r = item.getBoundingClientRect();
        item.classList.toggle('is-drop-before', event.clientY < r.top + r.height / 2);
        item.classList.toggle('is-drop-after', event.clientY >= r.top + r.height / 2);
      });
      item.addEventListener('dragleave', () => item.classList.remove('is-drop-before', 'is-drop-after'));
      item.addEventListener('drop', (event) => {
        event.preventDefault();
        const r = item.getBoundingClientRect();
        const to = i + (event.clientY >= r.top + r.height / 2 ? 1 : 0);
        move(dragging, to);
        dragging = null;
      });
      item.addEventListener('dragend', () => { dragging = null; draw(); });
      return item;
    }));
    list.querySelector('.is-on')?.scrollIntoView({ block: 'nearest' });
  }

  /** Slide `from` to before index `to` (counted before it was taken out). */
  function move(from, to) {
    if (from == null || to === from || to === from + 1) { draw(); return; }
    ctx.change(() => {
      const [slide] = ctx.deck.slides.splice(from, 1);
      const at = to > from ? to - 1 : to;
      ctx.deck.slides.splice(at, 0, slide);
      ctx.at = at;
    });
  }
  function duplicate(i) {
    ctx.change(() => { ctx.deck.slides.splice(i + 1, 0, copyOf(ctx.deck.slides[i])); ctx.at = i + 1; });
  }
  function remove(i) {
    if (ctx.deck.slides.length < 2) { ctx.setStatus('A presentation keeps at least one slide'); return; }
    ctx.change(() => { ctx.deck.slides.splice(i, 1); ctx.at = Math.min(i, ctx.deck.slides.length - 1); });
  }
  function slideMenu(x, y, i) {
    const off = !ctx.writable;
    menu(x, y, [
      ...Object.entries(LAYOUTS).slice(0, 3).map(([id, l]) => ({ label: `New slide: ${l.name.toLowerCase()}`, disabled: off, run: () => ctx.change(() => { ctx.deck.slides.splice(i + 1, 0, newSlide(id)); ctx.at = i + 1; }) })),
      '-',
      { label: 'Duplicate slide', key: '⌘D', disabled: off, run: () => duplicate(i) },
      { label: 'Move up', disabled: off || i === 0, run: () => move(i, i - 1) },
      { label: 'Move down', disabled: off || i === ctx.deck.slides.length - 1, run: () => move(i, i + 2) },
      '-',
      { label: 'Present from this slide', run: () => ctx.present(i) },
      { label: 'Delete slide', key: '⌫', danger: true, disabled: off || ctx.deck.slides.length < 2, run: () => remove(i) },
    ]);
  }

  strip.addEventListener('keydown', (event) => {
    const mod = event.metaKey || event.ctrlKey;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); ctx.go(ctx.at + (event.key === 'ArrowDown' ? 1 : -1)); }
    else if ((event.key === 'Backspace' || event.key === 'Delete') && ctx.writable) { event.preventDefault(); remove(ctx.at); }
    else if (mod && event.key.toLowerCase() === 'd' && ctx.writable) { event.preventDefault(); duplicate(ctx.at); }
    else return;
    event.stopPropagation();
  });

  return { draw, strip };
}
