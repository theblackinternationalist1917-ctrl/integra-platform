'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { opmlSources } = require('../src/main/news/newsOpml');
const { newsThumbs } = require('../src/main/news/newsThumbs');

test('an OPML feed list gives its web feeds once each, with images off', () => {
  const sources = opmlSources(`<?xml version="1.0"?><opml version="2.0"><body><outline text="Climate">
    <outline text="Carbon [Brief]" xmlUrl="https://example.org/feed" htmlUrl="https://example.org/"/>
    <outline title="Again" xmlUrl="https://example.org/feed"/>
    <outline text="Local" xmlUrl="file:///etc/passwd"/><outline text="Script" xmlUrl="javascript:alert(1)"/>
    <outline text="No site" xmlUrl="http://news.example.net/rss"/></outline></body></opml>`);
  assert.deepEqual(sources, [
    { title: 'Carbon  Brief', url: 'https://example.org/', feed: 'https://example.org/feed', images: false },
    { title: 'No site', url: 'http://news.example.net/rss', feed: 'http://news.example.net/rss', images: false },
  ]);
});

test('thumbnails are served only for pictures the river was handed', async () => {
  const thumbs = newsThumbs({ nativeImage: {} });
  assert.equal(thumbs.urlFor('file:///etc/passwd'), null);
  assert.equal(thumbs.urlFor('data:image/png;base64,AA'), null);
  assert.match(thumbs.urlFor('https://example.org/a.png'), /^integra-news:\/\/thumb\/[0-9a-f]{32}$/);
  const unknown = await thumbs.handle({ url: `integra-news://thumb/${'0'.repeat(32)}` });
  assert.equal(unknown.status, 404);
  assert.equal((await thumbs.handle({ url: 'integra-news://thumb/../../etc' })).status, 404);
});
