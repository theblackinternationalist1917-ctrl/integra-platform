'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const test = require('node:test');
const { createSeedHttpServer, createHttpSeedClient } = require('../src/kernel/mesh/commonsTransport');
const { generateIdentity, signEnvelope } = require('../src/kernel/mesh/crypto');

const route = '/commons/approvals.json';
const seedPeer = { id: 'approvals-smoke' };
const oversizedSnapshot = { attestations: ['a'.repeat(1024 * 1024)] };

async function listen(t, server) {
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

test('a Commons mirror serves signed approvals when a snapshot is available', async t => {
  let approvals = null;
  const base = await listen(t, createSeedHttpServer({ seedPeer, readApprovals: async () => approvals }));
  const client = createHttpSeedClient(base);
  const missing = await fetch(base + route);
  assert.equal(missing.status, 404);
  await missing.body.cancel();
  assert.equal(await client.fetchCommonsApprovals(), null);

  const payload = {
    type: 'integra.commons.approval.v1', version: 1, expiresAt: Date.now() + 60_000,
    approved: ['a'.repeat(64)], revoked: ['b'.repeat(64)],
  };
  approvals = {
    attestations: Array.from({ length: 2 }, () => {
      const { publicKey, secretKey } = generateIdentity();
      return signEnvelope(payload, secretKey, publicKey);
    }),
  };
  const response = await fetch(base + route);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^application\/json\b/);
  assert.deepEqual(await response.json(), approvals);
  assert.deepEqual(await client.fetchCommonsApprovals(), approvals);

  approvals = oversizedSnapshot;
  await assert.rejects(client.fetchCommonsApprovals(), /HTTP 400/);
});

test('a legacy mirror without the approvals route remains usable', async t => {
  const base = await listen(t, createServer((request, response) => {
    if (request.url === '/commons/index.json') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      return response.end('{"version":2,"packages":[]}');
    }
    response.writeHead(404, { 'Content-Type': 'text/html' });
    response.end('<h1>Not found</h1>');
  }));
  const client = createHttpSeedClient(base);
  assert.equal(await client.fetchCommonsApprovals(), null);
  assert.deepEqual(await client.fetchCommonsCatalog(), { version: 2, packages: [] });
});

test('the approvals client rejects malformed JSON and oversized streamed bodies', async t => {
  let body = '{"attestations":';
  const base = await listen(t, createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.write(body);
    response.end();
  }));
  const client = createHttpSeedClient(base);
  await assert.rejects(client.fetchCommonsApprovals(), /JSON/i);
  body = '{}';
  await assert.rejects(client.fetchCommonsApprovals(), /invalid Commons approval snapshot/i);
  body = JSON.stringify(oversizedSnapshot);
  await assert.rejects(client.fetchCommonsApprovals(), /exceeds 1 MiB/i);
});
