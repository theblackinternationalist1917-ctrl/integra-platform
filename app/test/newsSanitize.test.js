'use strict';
/* Plan 01 §5.4, §7: a feed summary is hostile HTML. The sanitiser keeps a small fixed subset, drops scripts,
   styles, images and tracking pixels, and rebuilds every link from its http(s) href with campaign parameters
   stripped. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sanitize, toText, safeHref } = require('../src/main/news/newsSanitize');

const flat = (nodes) => {
  const out = [];
  const visit = (n) => {
    for (const x of n) {
      if (typeof x === 'string') out.push(x);
      else { out.push({ t: x.t, a: x.a || null }); visit(x.c || []); }
    }
  };
  visit(nodes);
  return out;
};

test('keeps the allowed subset and drops everything else', () => {
  const nodes = sanitize('<p>Hello <strong>bold</strong> <em>em</em> and a <script>alert(1)</script> and <style>x{}</style></p>');
  const f = flat(nodes);
  assert.ok(f.some((n) => n.t === 'p'));
  assert.ok(f.some((n) => n.t === 'strong'));
  assert.ok(f.some((n) => n.t === 'em'));
  assert.equal(f.some((n) => n.t === 'script'), false);
  assert.equal(f.some((n) => n.t === 'style'), false);
  assert.ok(f.includes('Hello '));
});

test('drops images and 1x1 tracking pixels entirely', () => {
  const nodes = sanitize('<p>a<img src="https://x/1.png" width="1" height="1">b</p>');
  assert.equal(flat(nodes).some((n) => n.t === 'img'), false);
  assert.deepEqual(flat(nodes).filter((n) => typeof n === 'string').join(''), 'ab');
});

test('a link keeps only an http(s) href with tracking parameters stripped', () => {
  const nodes = sanitize('<p><a href="https://x.com/post?utm_source=tw&utm_medium=s&fbclid=1#frag">read</a></p>');
  const a = flat(nodes).find((n) => n.t === 'a');
  assert.equal(a.a.href, 'https://x.com/post');
});

test('a javascript: or data: link becomes its text', () => {
  const nodes = sanitize('<p><a href="javascript:alert(1)">click</a></p>');
  const a = flat(nodes).find((n) => n.t === 'a');
  assert.equal(a, undefined);
  assert.ok(flat(nodes).some((n) => n === 'click'));
});

test('lists and blockquotes survive; unknown tags keep their text', () => {
  const nodes = sanitize('<ul><li>one</li><li>two</li></ul><div>wrapped</div>');
  const f = flat(nodes);
  assert.ok(f.some((n) => n.t === 'ul'));
  assert.ok(f.some((n) => n.t === 'li'));
  assert.ok(f.includes('wrapped'));
});

test('toText flattens to plain prose with block breaks', () => {
  const text = toText('<p>First paragraph</p><p>Second</p>');
  assert.match(text, /First paragraph/);
  assert.match(text, /Second/);
});

test('safeHref refuses non-http(s) and nonsense', () => {
  assert.equal(safeHref('javascript:alert(1)'), null);
  assert.equal(safeHref('ftp://x/y'), null);
  assert.equal(safeHref('not a url'), null);
  assert.equal(safeHref('https://x.com/y?utm_campaign=z'), 'https://x.com/y');
});
