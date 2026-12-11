/*
 * Live preview decorates the right ranges, and leaves literal text alone.
 *
 * `build()` only needs `state` and `visibleRanges`, so it is tested against a real
 * `EditorState` and a two-field fake view — no DOM, no window, no CodeMirror view layer.
 *
 * Every case here is one that was found broken. The first version of this module shipped
 * four bugs that a screenshot would not have shown, and each has a test below.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { build } from '../src/renderer/js/livePreview.js';

/**
 * Decorations over `body`, with the caret parked on a trailing line.
 *
 * The caret position matters more than it looks: live preview deliberately leaves the
 * line you are working on as source, so a caret inside the text under test would make
 * every assertion trivially pass. An earlier probe did exactly that and read as "no bugs".
 */
function decorate(body) {
  const doc = `${body}\n\nX`;
  const state = EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage })],
    selection: { anchor: doc.length },
  });
  const out = [];
  build({ state, visibleRanges: [{ from: 0, to: doc.length }] }).between(
    0,
    body.length,
    (from, to, deco) => {
      out.push({ kind: deco.spec.widget?.kind ?? 'hidden', text: doc.slice(from, to), from, to });
    },
  );
  return out;
}

const kinds = (body) => decorate(body).map((d) => d.kind);
const chip = (body, kind) => decorate(body).find((d) => d.kind === kind);

// --- the destructuring bug ---------------------------------------------------------------
// `for (const [match, a, b] of matchAll(...))` binds `match` to the matched *string*, whose
// `.index` is undefined and whose `[0]` is one character. Every wikilink range was NaN, and
// the symptom was a zero-width chip rather than an error.

test('a wikilink covers its whole source range', () => {
  const found = chip('see [[Target Note]] ok', 'wikilink');
  assert.ok(found, 'no wikilink chip was produced');
  assert.equal(found.text, '[[Target Note]]');
  assert.ok(Number.isFinite(found.from) && Number.isFinite(found.to), 'range is not finite');
  assert.ok(found.to > found.from, 'chip is zero-width');
});

test('an aliased wikilink renders and keeps its target', () => {
  const found = chip('see [[Target Note|the alias]] ok', 'wikilink');
  assert.ok(found, 'an aliased wikilink produced no chip');
  assert.equal(found.text, '[[Target Note|the alias]]');
});

// --- literal regions ------------------------------------------------------------------------
// A `#` in a shell script is a comment and `[[x]]` in a code sample is what the sample says.
// The first version tested for a fence with a line-level regex, which skipped the fence line
// itself and decorated everything between two fences.

test('a tag inside a fenced code block is left alone', () => {
  assert.ok(!kinds('```\n#tag here\n```').includes('tag'));
});

test('a tag inside an indented code block is left alone', () => {
  assert.ok(!kinds('    #tag here').includes('tag'));
});

test('a wikilink inside inline code is left alone', () => {
  assert.ok(!kinds('use `[[literal]]` here').includes('wikilink'));
});

// --- URL is punctuation only inside a link ---------------------------------------------------
// Hiding every `URL` node made a bare autolink disappear from the document entirely.

test('a bare url is not hidden', () => {
  const found = decorate('https://example.com/p#frag');
  assert.equal(found.length, 0, `a bare url was decorated: ${JSON.stringify(found)}`);
});

test("a link's url is hidden, because its text is what you read", () => {
  const hidden = decorate('see [the part](https://example.com) ok')
    .filter((d) => d.kind === 'hidden')
    .map((d) => d.text);
  assert.ok(hidden.includes('https://example.com'), `url stayed visible: ${hidden.join(' ')}`);
});

// --- the rule itself --------------------------------------------------------------------------

/** How many decorations `build` produces for a document with the caret at `anchor`. */
function decorationsAt(doc, anchor) {
  const state = EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage })],
    selection: { anchor },
  });
  const out = [];
  build({ state, visibleRanges: [{ from: 0, to: doc.length }] }).between(0, doc.length, () =>
    out.push(1),
  );
  return out.length;
}

test('a construct keeps its source only while the caret is in it', () => {
  const doc = 'see [[Target Note]] ok';
  // The link runs 4..19. Inside it, the source shows; three characters earlier, on the
  // same line, it is a chip. The rule is the construct, not the line it sits on.
  assert.equal(decorationsAt(doc, 8), 0, 'the caret is inside the link');
  assert.ok(decorationsAt(doc, 2) > 0, 'the caret is elsewhere on the line');
  assert.ok(decorationsAt(doc, 21) > 0, 'the caret is after it');
});

test("a heading's hash hides while its text is being typed", () => {
  // The reported case: `#` stayed on screen for as long as the caret was anywhere on the
  // line, which is the whole time you are writing the heading.
  const doc = '# How to add a text';
  assert.ok(decorationsAt(doc, doc.length) > 0, 'caret at the end: the hash is hidden');
  assert.equal(decorationsAt(doc, 1), 0, 'caret on the hash itself: it shows');
});

test('tags and highlights render', () => {
  assert.equal(chip('a #alpha b', 'tag')?.text, '#alpha');
  assert.equal(chip('a ==marked== b', 'highlight')?.text, '==marked==');
});

// --- the range set's own invariant --------------------------------------------------------------
// RangeSetBuilder throws on unsorted or overlapping input, which would take the editor down
// with it. Both passes run independently and a tag inside a link overlaps by construction.

test('overlapping constructs do not throw, and stay ordered', () => {
  const found = decorate('a [[note #tag inside]] b [text](#anchor) ==x== #t');
  let last = -1;
  for (const d of found) {
    assert.ok(d.from >= last, `ranges out of order at ${d.from} after ${last}`);
    last = d.to;
  }
});

test('a document of markdown noise does not throw', () => {
  const noise = '# h\n**b** *i* `c` > q\n- l\n[[w]] #t ==h== [x](y)\n```\n#not\n```\n';
  assert.doesNotThrow(() => decorate(noise.repeat(40)));
});
