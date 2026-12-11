import test from 'node:test';
import assert from 'node:assert/strict';
import { nextCut, calm } from '../src/renderer/js/reveal.js';
import { motion, countUp } from '../src/renderer/js/goalsKit.js';

test('shared motion helpers honor app and system preferences without delaying completion', async t => {
  const previous = { document: globalThis.document, matchMedia: globalThis.matchMedia };
  t.after(() => { Object.assign(globalThis, previous); });
  globalThis.document = { documentElement: { dataset: {} } };
  let systemReduced = false, animations = 0;
  globalThis.matchMedia = () => ({ matches: systemReduced });
  const node = { animate() { animations++; return { finished: Promise.resolve() }; } };
  for (const preference of ['off', 'reduced']) {
    document.documentElement.dataset.motion = preference;
    assert.equal(calm(), true);
    await motion(node, [], { duration: 160 });
    countUp(node, 12);
    assert.equal(node.textContent, '12');
  }
  delete document.documentElement.dataset.motion;
  systemReduced = true;
  assert.equal(calm(), true);
  await motion(node, [], { duration: 160 });
  assert.equal(animations, 0);
  systemReduced = false;
  assert.equal(calm(), false);
  await motion(node, [], { duration: 160 });
  assert.equal(animations, 1);
});

test('text is revealed whole words at a time, at a pace set by the backlog', () => {
  const text = 'The deadline for the edition is Friday the fifteenth, before the printer closes.';
  let shown = 0; const pieces = [];
  while (shown < text.length) { const cut = nextCut(shown, text); pieces.push(text.slice(shown, cut)); shown = cut; }
  assert.equal(pieces.join(''), text);
  assert.ok(pieces.slice(0, -1).every(p => p.endsWith(' ')), 'every piece but the last ends at a word boundary');
  assert.ok(pieces.length > 3 && pieces.length < 20, `revealed in ${pieces.length} pieces`);
});

test('a big backlog is caught up quickly, a small one a word at a time', () => {
  const long = 'word '.repeat(2000);
  assert.ok(nextCut(0, long) >= long.length / 12, 'a twelfth of the backlog at least');
  assert.equal(nextCut(0, 'Hi there'), 8, 'a short text is one piece: the word past the minimum is finished');
  assert.equal(nextCut(0, 'Hello there, friend'), 'Hello '.length);
  assert.equal(nextCut(8, 'Hi there'), 8);
});
