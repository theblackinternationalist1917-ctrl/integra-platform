/*
 * Formatting a box while the caret is in it (deckBar → deckCanvas): the canvas refuses to redraw
 * under the text being written (`if (editing) return;`), so a ribbon menu change — Centre, vertical
 * position, bullets, text style, size — must reach the page by repainting the live box's own style.
 * `refreshEditing` is the seam: it repaints the box being written with the same painter drawing
 * builds elements from, and does nothing when nothing is being written.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newDeck, THEMES } from '../src/renderer/js/deckModel.js';
import { deckCanvas } from '../src/renderer/js/deckCanvas.js';

class Node {
  constructor(tag, cls) {
    this.tagName = String(tag).toUpperCase();
    this.className = cls || '';
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.style = Object.assign({ setProperty: (k, v) => { this.style[k] = v; } });
    const set = new Set();
    this.classList = {
      add: (c) => { this.className = [...new Set([...this.className.split(/\s+/), ...c.split(/\s+/)])].filter(Boolean).join(' '); set.add(c); },
      remove: (c) => { this.className = this.className.split(/\s+/).filter((x) => x !== c).join(' '); set.delete(c); },
      toggle: (c, on) => { set[on ? 'add' : 'delete'](c); },
      contains: (c) => set.has(c) || this.className.split(/\s+/).includes(c),
    };
  }
  append(...nodes) { for (const n of nodes) { if (n) { n.parentNode = this; this.children.push(n); } } }
  replaceChildren(...nodes) { for (const n of this.children) n.parentNode = null; this.children = nodes.filter(Boolean); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    const m = sel.match(/^\[(?:data-id=)"?(.+?)"?\]$/) || sel.match(/^\.([-\w]+)$/) || sel.match(/^\[data-([^=]+)=?\]$/);
    const out = [];
    const walk = (n) => { for (const c of n.children) { out.push(c); walk(c); } };
    walk(this);
    return out.filter((n) => {
      if (!m) return false;
      if (sel.startsWith('[data-id=') || sel.startsWith('[data-id="')) return n.dataset.id === m[1];
      if (sel.startsWith('[data-')) return n.dataset[m[1]] != null;
      return n.className.split(/\s+/).includes(m[1]);
    });
  }
  closest(cls) {
    const token = cls.replace(/^\./, '');
    for (let n = this; n; n = n.parentNode) if (n.className?.split(/\s+/).includes(token)) return n;
    return null;
  }
  focus() {}
  blur() {}
  setAttribute() {}
  getAttribute() { return null; }
  appendChild(n) { this.append(n); return n; }
  remove() { const p = this.parentNode; if (p) p.children = p.children.filter((c) => c !== this); this.parentNode = null; }
  contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
  addEventListener() {}
  removeEventListener() {}
}

let editingState = 'start';

const withDom = (t, run) => {
  const saved = { document: globalThis.document, window: undefined };
  const self = globalThis; self.document = { createElement: (tag) => new Node(tag), caretRangeFromPoint: undefined, addEventListener: () => {}, removeEventListener: () => {} };
  globalThis.getSelection = () => ({ removeAllRanges: () => {}, addRange: () => {}, selectAllChildren: () => {}, collapseToEnd: () => {} });
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  globalThis.ResizeObserver = class { observe() {} };
  globalThis.CSS = { escape: (v) => v };
  globalThis.createImageBitmap = undefined;
  t.after(() => {
    globalThis.document = saved.document;
    delete globalThis.getSelection; delete globalThis.addEventListener; delete globalThis.removeEventListener;
    delete globalThis.ResizeObserver; delete globalThis.CSS;
  });
  return run();
};

function deckWith(align) {
  const deck = newDeck('Field notes');
  deck.slides[0].elements = [
    { id: 't1', type: 'text', role: 'body', x: 340, y: 300, w: 600, h: 90, size: 26, align, valign: 'top', bullets: false,
      paras: [{ runs: [{ text: 'Centre me' }] }] },
  ];
  return deck;
}

test('a box being written follows the ribbon: its style is repainted, structure untouched', (t) => {
  const deck = deckWith('left');
  const host = new Node('div', 'deck-centre');
  const ctx = {
    deck, at: 0, writable: true, selected: new Set(['t1']),
    slide: () => deck.slides[0],
    snapshot: () => 's0',
    change: (fn) => fn(),
    committed: () => {},
    stopWriting: () => {},
  };
  const canvas = withDom(t, () => deckCanvas(host, ctx));
  const stage = host.querySelectorAll('.deck-stage')[0];
  stage.clientWidth = 900; stage.clientHeight = 600;
  canvas.draw();
  const canvasNode = () => host.querySelectorAll('[data-id="t1"]')[0];      // the slide's own box, not anything alike
  assert.equal(canvasNode().style.textAlign, 'left', 'the draw is left first');
  canvas.startEditing('t1', null);
  assert.equal(canvasNode().classList.contains('is-writing'), true, 'the box is being written');
  ctx.slide().elements[0].align = 'center';                                // what the ribbon's Centre does to the model
  canvas.refreshEditing();
  assert.equal(canvasNode().style.textAlign, 'center', 'the box being written follows the model');
  const body = canvasNode().querySelector('.deck-text-body');
  assert.equal(body.children.length, 1, 'the paragraphs and runs were not rebuilt');
  assert.equal(body.children[0].children[0].textContent, 'Centre me');
});

test('nothing is repainted when nothing is being written', (t) => {
  const deck = deckWith('left');
  const host = new Node('div', 'deck-centre');
  const ctx = {
    deck, at: 0, writable: true, selected: new Set(),
    slide: () => deck.slides[0],
    snapshot: () => 's0',
    change: (fn) => fn(),
    committed: () => {},
    stopWriting: () => {},
  };
  const canvas = withDom(t, () => deckCanvas(host, ctx));
  const stage = host.querySelectorAll('.deck-stage')[0];
  stage.clientWidth = 900; stage.clientHeight = 600;
  canvas.draw();
  const before = host.querySelectorAll('[data-id="t1"]')[0].style.textAlign;
  canvas.refreshEditing();                                                // no editing anywhere: the draw already showed the model
  assert.equal(host.querySelectorAll('[data-id="t1"]')[0].style.textAlign, before);
});
