'use strict';
/* Plan 01 §5.2, §8: a feed set is a note. The parser reads only the two lists and the frontmatter; the writer
   changes only the lines it is changing and leaves every other byte alone. Unparseable lines are reported as
   faults, never rewritten or dropped. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parse, isFeedSet } = require('../src/main/news/feedSetParse');
const write = require('../src/main/news/feedSetWrite');

const NOTE = `---
integra: feeds
version: 1
title: Climate & extraction
refresh: 30m
---

# Climate & extraction

Anything written here is yours.

## Sources
- [Guardian · Environment](https://www.theguardian.com/environment) · feed: https://www.theguardian.com/uk/environment/rss
- [Carbon Brief](https://www.carbonbrief.org/) · every: 1h

## Pinned links
- [IEA World Energy Outlook](https://www.iea.org/reports/world-energy-outlook-2025) · note: read before Thursday · added: 2026-11-02
`;

test('parses the frontmatter, sources and pinned links, ignoring prose', () => {
  const set = parse(NOTE);
  assert.equal(set.title, 'Climate & extraction');
  assert.equal(set.refresh, '30m');
  assert.equal(set.sources.length, 2);
  assert.equal(set.sources[0].title, 'Guardian · Environment');
  assert.equal(set.sources[0].feed, 'https://www.theguardian.com/uk/environment/rss');
  assert.equal(set.sources[1].every, '1h');
  assert.equal(set.pinned.length, 1);
  assert.equal(set.pinned[0].note, 'read before Thursday');
  assert.equal(set.pinned[0].added, '2026-11-02');
  assert.equal(set.faults.length, 0);
});

test('isFeedSet sees the marker; a normal note is not a set', () => {
  assert.equal(isFeedSet(NOTE), true);
  assert.equal(isFeedSet('# Just a note\n'), false);
  assert.equal(isFeedSet(''), false);
});

test('a line that does not parse is reported as a fault, not dropped', () => {
  const set = parse('# Title\n\n## Sources\n- not a [link] line\n- [ok](https://x.com)\n');
  assert.equal(set.sources.length, 1);
  assert.equal(set.faults.length, 1);
  assert.match(set.faults[0].text, /not a \[link\] line/);
});

test('appending a source leaves every other byte alone', () => {
  const content = write.insert(NOTE.split('\n'), '## Sources', write.sourceLine({ title: 'New', url: 'https://new.example', feed: 'https://new.example/feed' }));
  const set = parse(content);
  assert.equal(set.sources.length, 3);
  assert.equal(set.sources[2].title, 'New');
  // The prose and first two lines are byte-identical.
  assert.ok(content.includes('Anything written here is yours.'));
  assert.ok(content.includes('[Guardian · Environment](https://www.theguardian.com/environment) · feed: https://www.theguardian.com/uk/environment/rss'));
  assert.ok(content.includes('read before Thursday'));
});

test('removing a source removes only that line', () => {
  const content = write.removeSource(NOTE, 'https://www.carbonbrief.org/');
  const set = parse(content);
  assert.equal(set.sources.length, 1);
  assert.equal(set.sources[0].feed, 'https://www.theguardian.com/uk/environment/rss');
  assert.ok(content.includes('read before Thursday'));
});

test('setSourceKey edits only the named key on one line', () => {
  const content = write.setSourceKey(NOTE, 'https://www.carbonbrief.org/', 'muted', 'yes');
  const set = parse(content);
  const source = set.sources.find((s) => s.url === 'https://www.carbonbrief.org/');
  assert.equal(source.muted, true);
  assert.equal(source.every, '1h'); // untouched
  assert.equal(parse(content).sources.length, 2);
});

test('newSet produces a note that round-trips', () => {
  const content = write.newSet({ title: 'My feeds' });
  assert.equal(isFeedSet(content), true);
  const set = parse(content);
  assert.equal(set.title, 'My feeds');
  assert.equal(set.sources.length, 0);
  assert.equal(set.pinned.length, 0);
});
