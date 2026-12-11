'use strict';
/* Plan 01 §5.4, §7: the SSRF hook behind every fetch — a DNS answer that is loopback, private, link-local or
   multicast is refused, so a package full of sources cannot probe the person's home network. Checked after DNS
   so a rebinding attack cannot dodge it. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const dns = require('node:dns');
const http = require('node:http');
const { once } = require('node:events');
const { privateAddress, safeFetch } = require('../src/main/net/safeFetch');

test('refuses IPv4 loopback and RFC1918 ranges', () => {
  for (const ip of ['127.0.0.1', '10.0.0.1', '192.168.1.1', '172.16.0.1', '172.31.255.255', '169.254.1.1', '0.0.0.0']) {
    assert.equal(privateAddress(ip), true, ip);
  }
});

test('refuses the CGNAT range, multicast and broadcast', () => {
  for (const ip of ['100.64.0.1', '100.127.255.255', '224.0.0.1', '255.255.255.255']) {
    assert.equal(privateAddress(ip), true, ip);
  }
});

test('allows a public address', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34']) {
    assert.equal(privateAddress(ip), false, ip);
  }
});

test('refuses IPv6 loopback, ULA and link-local', () => {
  for (const ip of ['::1', '::', 'fc00::1', 'fd00::1', 'fe80::1', 'ff02::1']) {
    assert.equal(privateAddress(ip), true, ip);
  }
});

test('refuses an IPv4-mapped private address', () => {
  assert.equal(privateAddress('::ffff:127.0.0.1'), true);
  assert.equal(privateAddress('::ffff:8.8.8.8'), false);
});

test('the fetcher returns a checked DNS address in the format the socket requests', async (t) => {
  const server = http.createServer((_req, res) => res.end('fixture'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  t.mock.method(dns, 'lookup', (_host, _options, callback) => queueMicrotask(() => callback(null, '127.0.0.1', 4)));
  const url = `http://fixture.test:${server.address().port}/`;
  await assert.rejects(safeFetch(url), { code: 'ELOCAL' });
  const response = await safeFetch(url, { allowLocal: true });
  assert.equal(response.body.toString(), 'fixture');
});
