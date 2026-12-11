'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { test } = require('node:test');
const { discoverOne } = require('../src/main/news/newsDiscover');
const { newsScheduler } = require('../src/main/news/newsScheduler');

async function site(t, handle) {
  const server = http.createServer(handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('uses a declared relative feed ahead of website extraction', async t => {
  const origin = await site(t, (req, res) => {
    if (req.url === '/feeds/posts.xml') {
      res.writeHead(200, { 'Content-Type': 'application/rss+xml' });
      res.end('<rss version="2.0"><channel><title>Posts</title><item><title>An update</title><link>https://example.org/update</link></item></channel></rss>');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><head><link rel="alternate" type="application/rss+xml" href="../feeds/posts.xml"></head></html>');
  });
  const result = await discoverOne(`${origin}/news/`, { allowLocal: true });
  assert.equal(result.found, 'feed');
  assert.equal(result.feed, `${origin}/feeds/posts.xml`);
});

test('a website preview becomes a repeatable feed with stable ids and Added dates', async t => {
  let edition = 1, conditionalChecks = 0;
  const origin = await site(t, (req, res) => {
    if (req.url !== '/') { res.writeHead(404).end(); return; }
    const etag = `"edition-${edition}"`;
    if (req.headers['if-none-match'] === etag) { conditionalChecks++; res.writeHead(304).end(); return; }
    const row = (id, added) => `<li><a href="/posts/${id}">Story ${id}</a><span class="date-added">Added <time datetime="${added}">${added}</time></span><span>Published <time datetime="1970-01-01">1970-01-01</time></span></li>`;
    res.writeHead(200, { 'Content-Type': 'text/html', ETag: etag });
    res.end(`<title>Web journal</title><main><section class="latest"><h2>Latest additions</h2><ul>
      ${edition === 2 ? row(3, '2025-01-03') : ''}${row(2, '2025-01-02')}${row(1, '2025-01-01')}
      </ul></section><section class="related"><ul><li><a href="/old-one">Related one</a></li><li><a href="/old-two">Related two</a></li></ul></section></main>`);
  });
  let choices = 0;
  const source = await discoverOne(`${origin}/`, { allowLocal: true, choose: async candidates => {
    choices++;
    return candidates.find(candidate => candidate.layout.includes('.latest')).id;
  } });
  assert.equal(source.found, 'website');
  assert.deepEqual(source.sample, ['Story 2', 'Story 1']);
  assert.equal(choices, 1);

  const storage = new Map();
  const store = { readJson: async key => storage.get(key), writeJson: async (key, value) => storage.set(key, value) };
  const scheduler = newsScheduler({ store, vault: { isOpen: true, root: 'fixture', generation: 1 }, allowLocal: true, collectSources: async () => [source] });
  const set = { sources: [source] };
  await scheduler.checkNow();
  const first = await scheduler.itemsFor(set);
  assert.deepEqual(first.map(item => item.title), ['Story 2', 'Story 1']);
  assert.equal(new Date(first[0].published).toISOString().slice(0, 10), '2025-01-02');
  edition = 2;
  await scheduler.checkNow();
  const updated = await scheduler.itemsFor(set);
  assert.deepEqual(updated.map(item => item.title), ['Story 3', 'Story 2', 'Story 1']);
  assert.deepEqual(updated.slice(1).map(item => item.id), first.map(item => item.id));
  await scheduler.checkNow();
  assert.equal(conditionalChecks, 1);
  assert.equal(choices, 1);
});
