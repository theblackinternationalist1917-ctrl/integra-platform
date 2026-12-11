'use strict';
/* Plan 01 §8 stage 1: RSS, Atom and JSON Feed all normalise to one item shape, ids are stable, and a
   feed that lies about a future date is clamped rather than allowed to pin itself to the top. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseFeed } = require('../src/main/news/newsParse');

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Guardian Environment</title>
    <link>https://example.com/env</link>
    <description>Climate news</description>
    <item>
      <title>First &amp; headline</title>
      <link>https://example.com/a/1</link>
      <guid isPermaLink="true">https://example.com/a/1</guid>
      <pubDate>Tue, 03 Nov 2026 09:00:00 GMT</pubDate>
      <description>&lt;p&gt;A paragraph.&lt;/p&gt;</description>
    </item>
    <item>
      <title>Second</title>
      <link>https://example.com/a/2</link>
      <guid>custom-guid-2</guid>
      <pubDate>Tue, 03 Nov 2026 08:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>`;

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom Feed</title>
  <entry>
    <id>tag:example.com,2026:one</id>
    <title>Atom title</title>
    <link href="https://example.com/atom/1"/>
    <published>2026-11-03T09:00:00Z</published>
    <summary type="html">&lt;p&gt;Summary &lt;strong&gt;bold&lt;/strong&gt;&lt;/p&gt;</summary>
    <author><name>Ana</name></author>
  </entry>
</feed>`;

const JSON_FEED = JSON.stringify({
  version: 'https://jsonfeed.org/version/1.1',
  title: 'JSON Feed',
  items: [
    { id: 'jf-1', url: 'https://example.com/j/1', title: 'JF one', date_published: '2026-11-03T09:00:00Z', content_html: '<p>Body</p>' },
    { id: 'jf-2', url: 'https://example.com/j/2', title: 'JF two', date_published: '2026-11-03T08:00:00Z', summary: 'plain summary' },
  ],
});

test('RSS 2.0 normalises items with title, link, id and time', () => {
  const { title, items } = parseFeed(Buffer.from(RSS));
  assert.equal(title, 'Guardian Environment');
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'First & headline'); // entities decoded
  assert.equal(items[0].link, 'https://example.com/a/1');
  assert.equal(items[0].id, 'https://example.com/a/1');
  assert.ok(items[0].published > 0);
  assert.equal(items[1].id, 'custom-guid-2');
  assert.match(items[0].summaryHtml, /A paragraph/);
});

test('Atom 1.0 normalises entries, keeping the html summary', () => {
  const { title, items } = parseFeed(Buffer.from(ATOM));
  assert.equal(title, 'Atom Feed');
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Atom title');
  assert.equal(items[0].link, 'https://example.com/atom/1');
  assert.equal(items[0].author, 'Ana');
  assert.match(items[0].summaryHtml, /<strong>bold<\/strong>/);
});

test('JSON Feed 1.1 normalises items from content_html and summary', () => {
  const { title, items } = parseFeed(Buffer.from(JSON_FEED));
  assert.equal(title, 'JSON Feed');
  assert.equal(items.length, 2);
  assert.equal(items[0].id, 'jf-1');
  assert.equal(items[0].link, 'https://example.com/j/1');
  assert.match(items[0].summaryHtml, /Body/);
  assert.equal(items[1].summaryHtml, 'plain summary');
});

test('an item id is the sha of its link when the feed gives none', () => {
  const xml = `<rss version="2.0"><channel><title>T</title><item><title>X</title><link>https://example.com/x</link></item></channel></rss>`;
  const { items } = parseFeed(Buffer.from(xml));
  assert.equal(items[0].id.length, 64);
});

test('a future date is clamped to within a day of now', () => {
  const future = 'Wed, 03 Nov 2027 09:00:00 GMT';
  const xml = `<rss version="2.0"><channel><title>T</title><item><title>X</title><link>https://example.com/x</link><pubDate>${future}</pubDate></item></channel></rss>`;
  const { items } = parseFeed(Buffer.from(xml));
  assert.ok(items[0].published <= Date.now() + 24 * 3600 * 1000);
});

test('unreadable bytes throw a person-readable reason', () => {
  assert.throws(() => parseFeed(Buffer.from('<html><body>not a feed</body></html>')), /not readable/);
  assert.throws(() => parseFeed(Buffer.from('')), /Empty feed/);
});
