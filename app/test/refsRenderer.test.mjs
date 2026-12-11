import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRefs, isRefHref } from '../src/renderer/js/refs.js';
import { markdownTree } from '../src/renderer/js/chatMarkdown.js';

test('parseRefs finds wikilinks and integra addresses, in order, and ignores the rest', () => {
  const text = '- [[Note#Heading|Intro]]\n- [Venue](integra://open/plan/ab12cd/card/c1)\n[x](https://example.com) [y](integra://open/bogus/1)';
  const found = parseRefs(text);
  assert.deepEqual(found.map((f) => [f.ref, f.label]), [['Note#Heading', 'Intro'], ['integra://open/plan/ab12cd/card/c1', 'Venue']]);
});

test('isRefHref refuses anything that is not an integra open address', () => {
  assert.ok(isRefHref('integra://open/plan/ab12cd'));
  for (const bad of ['javascript:alert(1)', 'integra://join/abc', 'https://x.test', '', null]) assert.equal(isRefHref(bad), false);
});

test('an integra link renders as a marked anchor and a bad scheme stays text', () => {
  const [p] = markdownTree('[Plan](integra://open/plan/ab12cd) [bad](javascript:alert(1))');
  const a = p.children.find((c) => c.tag === 'a');
  assert.equal(a.attrs.href, 'integra://open/plan/ab12cd');
  assert.equal(a.attrs['data-ref'], '1');
  assert.ok(p.children.some((c) => c.tag === 'span'));
});

test('made references: wikilinks by kind of path, and plan card links that main can parse', async () => {
  const { wikilink, planCardLink } = await import('../src/renderer/js/refsLinks.js');
  const { parseRef } = await import('../src/main/refs/parse.js');
  assert.equal(wikilink('a/Venue.md'), '[[Venue]]');
  assert.equal(wikilink('a/Report.pdf'), '[[Report.pdf]]');
  assert.equal(wikilink('Field reports/'), '[[Field reports/]]');
  const link = planCardLink('ab12cd34ef56ab78', 'Launch [x]', 'c0ffee0123456789', 'Venue booked');
  assert.equal(link, '[Launch x › Venue booked](integra://open/plan/ab12cd34ef56ab78/card/c0ffee0123456789)');
  assert.equal(parseRef(link.match(/\((.*)\)/)[1]).sub.card, 'c0ffee0123456789');
});

test('course step links count unit and step from 1 and main can parse them', async () => {
  const { courseStepLink } = await import('../src/renderer/js/refsLinks.js');
  const { parseRef } = await import('../src/main/refs/parse.js');
  const items = [{ title: 'A' }, { title: 'B [x]' }];
  const course = { id: 'isb200', title: 'Ratios', units: [{ title: 'U1', items: [] }, { title: 'U2', items }] };
  const link = courseStepLink(course, course.units[1], items[1]);
  assert.equal(link, '[Ratios › U2 › B x](integra://open/course/isb200/unit/2/step/2)');
  const ref = parseRef(link.match(/\((.*)\)/)[1]);
  assert.equal(ref.kind, 'course');
  assert.deepEqual([ref.sub.unit, ref.sub.step], ['2', '2']);
});

test('an integra image is an embed: a marked anchor that refs.js draws as a card', () => {
  const [p] = markdownTree('![Step](integra://open/course/isb200/unit/2/step/3)');
  const a = p.children.find((c) => c.tag === 'a');
  assert.equal(a.attrs['data-embed'], '1');
  assert.equal(a.attrs['data-ref'], '1');
});
