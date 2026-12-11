'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { trackResponse } = require('./http_delivery');

for (const abort of [false, true]) test(`HTTP observations distinguish ${abort ? 'disconnect before response end' : 'finished response'}`, async () => {
  let delivery, resolveClosed;
  const closed = new Promise(resolve => { resolveClosed = resolve; });
  const server = http.createServer((_req, res) => {
    delivery = trackResponse(res, () => { if (delivery.closedAt) resolveClosed(); });
    res.writeHead(200); res.flushHeaders();
    if (!abort) res.end('complete response');
  });
  try {
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const received = new Promise((resolve, reject) => {
      const request = http.get(`http://127.0.0.1:${server.address().port}`, response => {
        if (abort) { response.destroy(); resolve(); }
        else { response.resume(); response.once('end', resolve); response.once('error', reject); }
      });
      request.once('error', reject);
    });
    let timer;
    try {
      await Promise.race([Promise.all([received, closed]), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('HTTP response did not settle within 5 seconds')), 5000);
      })]);
    } finally { clearTimeout(timer); }
    assert.equal(delivery.closedBeforeFinish, abort);
    assert.equal(Boolean(delivery.finishedAt), !abort);
    assert(delivery.startedAt && delivery.closedAt);
  } finally {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
});
