/*
 * Presentations' file format (deckModel.js): a new deck and its layouts, copies with new ids, and
 * `clean`, the gate every .slides file passes through — a stranger's file is bounded and rebuilt.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newDeck, newSlide, LAYOUTS, copyOf, clean, serialize, textOf, W, H } from '../src/renderer/js/deckModel.js';

test('a new deck opens on a title slide; every layout makes boxes inside the slide', () => {
  const deck = newDeck('Field notes');
  assert.equal(deck.integra, 'slides');
  assert.equal(textOf(deck.slides[0].elements[0]), 'Field notes');
  for (const id of Object.keys(LAYOUTS)) {
    for (const e of newSlide(id).elements) assert.ok(e.x >= 0 && e.y >= 0 && e.x + e.w <= W && e.y + e.h <= H, `${id} stays on the slide`);
  }
  const slide = newSlide('two');
  const copy = copyOf(slide);
  assert.notEqual(copy.id, slide.id);
  assert.notEqual(copy.elements[0].id, slide.elements[0].id);
  assert.deepEqual(clean(JSON.parse(serialize(deck))), deck, 'a deck survives its own file');
});

test('a hostile file is bounded and rebuilt, never trusted', () => {
  const raw = {
    integra: 'slides', theme: 'nope', slides: [{
      background: 'url(javascript:alert(1))', notes: 7,
      elements: [
        { type: 'text', x: 'NaN', y: 1e12, w: -5, h: 50, size: 99999, color: 'red; background: url(x)', align: 'sideways', paras: [{ runs: [{ text: 'ok', b: 1, color: '#ABCDEF', onclick: 'x' }, { text: '' }] }] },
        { type: 'image', src: 'https://evil.example/x.png' },
        { type: 'image', src: '../../etc/passwd' },
        { type: 'image', src: 'media/abc.png', x: 10, y: 10, w: 100, h: 100 },
        { type: 'script', src: 'x' },
        { type: 'shape', shape: 'star', fill: '#123456', radius: -3 },
      ],
    }],
  };
  const deck = clean(raw);
  assert.equal(deck.theme, 'paper');
  const [slide] = deck.slides;
  assert.equal(slide.background, null);
  assert.equal(slide.notes, '');
  const [text, image, shape] = slide.elements;
  assert.equal(slide.elements.length, 3, 'only the safe picture and the known kinds remain');
  assert.deepEqual({ x: text.x, y: text.y, w: text.w, size: text.size, color: text.color, align: text.align }, { x: 0, y: 2 * H, w: 4, size: 400, color: null, align: 'left' });
  assert.deepEqual(text.paras, [{ runs: [{ text: 'ok', b: true, color: '#abcdef' }] }]);
  assert.equal(image.src, 'media/abc.png');
  assert.deepEqual({ shape: shape.shape, fill: shape.fill, radius: shape.radius }, { shape: 'rect', fill: '#123456', radius: 0 });
  assert.throws(() => clean({ slides: [] }), /not an Integra presentation/);
  assert.equal(clean({ integra: 'slides', slides: [] }).slides.length, 1, 'never an empty deck');
});
