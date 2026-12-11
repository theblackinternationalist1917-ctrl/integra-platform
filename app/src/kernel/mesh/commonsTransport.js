'use strict';
/*
 * Blind Encrypted Seed Peer & Public Commons HTTP Transport (`src/kernel/mesh/commonsTransport.js`).
 *
 * Provides a zero-dependency Node `http` server & client speaking Integra's exact signed
 * manifest + ciphertext-only CAS chunk protocol:
 * - Zero decryption keys ever touch the seed server (blind ciphertext storage + Ed25519 verification).
 * - Public Commons mirrors serve static signed manifests + CAS chunks verifiable by any Solo user,
 *   Subnet, or Global Network without a commercial platform or central gatekeeper.
 */
const http = require('node:http');
const { URL } = require('node:url');

const MAX_JSON_BODY = 2 * 1024 * 1024;
const MAX_CHUNK_BODY = 2 * 1024 * 1024;
const MAX_APPROVAL_BODY = 1024 * 1024;
const COMMONS_TIMEOUT_MS = 10000;
const HEX64 = /^[0-9a-f]{64}$/;
const SAFE_SCOPE = /^[a-zA-Z0-9._-]{1,80}$/;

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limit) { req.destroy(); reject(new Error('Request body exceeds limit')); return; }
      parts.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length });
  res.end(body);
}

/**
 * Create an HTTP server backed by a `BlindSeedPeer` and optional `CommonsCatalog`.
 * Holds ZERO vault/area decryption keys.
 */
function createSeedHttpServer({ seedPeer, commons = null, readApprovals = null }) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const segs = url.pathname.split('/').filter(Boolean);

      if (req.method === 'GET' && url.pathname === '/health') {
        return sendJson(res, 200, { ok: true, id: seedPeer.id, blind: true });
      }

      if (req.method === 'GET' && url.pathname === '/commons/approvals.json') {
        const approvals = await readApprovals?.();
        if (!approvals) return sendJson(res, 404, { error: 'No Commons approvals' });
        if (Buffer.byteLength(JSON.stringify(approvals)) > MAX_APPROVAL_BODY) throw new Error('Commons approval snapshot exceeds 1 MiB');
        return sendJson(res, 200, approvals);
      }

      // Public Commons federated catalog index
      if (req.method === 'GET' && url.pathname === '/commons/index.json') {
        const items = commons ? commons.search({
          query: url.searchParams.get('q') || '',
          kind: url.searchParams.get('kind') || null,
          tag: url.searchParams.get('tag') || null,
        }) : [];
        return sendJson(res, 200, { version: 2, packages: items });
      }

      // Ciphertext chunk fetch (verifies BLAKE2b integrity on read)
      if (req.method === 'GET' && segs.length === 2 && segs[0] === 'chunks' && HEX64.test(segs[1])) {
        if (!(await seedPeer.cas.has(segs[1]))) return sendJson(res, 404, { error: 'Chunk not found' });
        const bytes = await seedPeer.cas.getCipherChunk(segs[1]);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length });
        return res.end(bytes);
      }

      // Scope-bound ciphertext chunk upload (quota-enforced + hash-verified)
      if (req.method === 'PUT' && segs.length === 4 && segs[0] === 'scopes' && SAFE_SCOPE.test(segs[1]) && segs[2] === 'chunks' && HEX64.test(segs[3])) {
        const bytes = await readBody(req, MAX_CHUNK_BODY);
        const hash = await seedPeer.storeCipherChunk(segs[1], bytes, segs[3]);
        return sendJson(res, 200, { ok: true, hash });
      }

      // Scope signed manifests (GET list / POST publish)
      if (segs.length === 3 && segs[0] === 'scopes' && SAFE_SCOPE.test(segs[1]) && segs[2] === 'manifests') {
        if (req.method === 'GET') {
          return sendJson(res, 200, { scopeId: segs[1], manifests: seedPeer.listManifests(segs[1]) });
        }
        if (req.method === 'POST') {
          const body = JSON.parse((await readBody(req, MAX_JSON_BODY)).toString('utf8'));
          const hash = seedPeer.storeManifest(segs[1], body.manifest || body);
          if (commons && body.publicCommons) commons.register(body.manifest || body, `seed://${seedPeer.id}`);
          return sendJson(res, 200, { ok: true, manifestHash: hash });
        }
      }

      // Scope signed Causal ACL logs (Organic Centralism survival & offline bootstrap)
      if (segs.length === 3 && segs[0] === 'scopes' && SAFE_SCOPE.test(segs[1]) && segs[2] === 'acl') {
        if (req.method === 'GET') {
          return sendJson(res, 200, { scopeId: segs[1], entries: seedPeer.getAclLog(segs[1]) });
        }
        if (req.method === 'POST') {
          const body = JSON.parse((await readBody(req, MAX_JSON_BODY)).toString('utf8'));
          const accepted = seedPeer.storeAclLog(segs[1], body.entries || []);
          return sendJson(res, 200, { ok: true, accepted });
        }
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      return sendJson(res, 400, { error: String(err?.message || 'Bad request').slice(0, 200) });
    }
  });
}

/** Client talking to any remote Blind Encrypted Seed Peer or Public Commons HTTP mirror. */
function createHttpSeedClient(baseUrl, { id = null } = {}) {
  const root = String(baseUrl || '').replace(/\/+$/, '');
  const peerId = id || root;

  async function reqJson(method, pathname, body = null, signal) {
    const res = await fetch(`${root}${pathname}`, {
      method,
      signal,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  return {
    id: peerId,
    health: () => reqJson('GET', '/health'),
    fetchCommonsCatalog: (query = '') => reqJson('GET', `/commons/index.json${query ? `?q=${encodeURIComponent(query)}` : ''}`,
      null, AbortSignal.timeout(COMMONS_TIMEOUT_MS)),
    async fetchCommonsApprovals() {
      const res = await fetch(`${root}/commons/approvals.json`, { redirect: 'error', signal: AbortSignal.timeout(COMMONS_TIMEOUT_MS) });
      if (res.status === 404) { await res.body?.cancel(); return null; }
      if (!res.ok || !res.body) {
        await res.body?.cancel();
        throw new Error('Commons approvals unavailable (HTTP ' + res.status + ')');
      }
      const reader = res.body.getReader();
      const parts = [];
      let length = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > MAX_APPROVAL_BODY) throw new Error('Commons approval snapshot exceeds 1 MiB');
          parts.push(value);
        }
        const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
        if (!data || !Array.isArray(data.attestations)) throw new Error('Invalid Commons approval snapshot');
        return data;
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    },
    listScopeManifests: (scopeId) => reqJson('GET', `/scopes/${encodeURIComponent(scopeId)}/manifests`),
    pushManifest: (scopeId, manifest, { publicCommons = false } = {}) =>
      reqJson('POST', `/scopes/${encodeURIComponent(scopeId)}/manifests`, { manifest, publicCommons }),
    pushAclLog: (scopeId, entries) => reqJson('POST', `/scopes/${encodeURIComponent(scopeId)}/acl`, { entries }),
    pullAclLog: (scopeId) => reqJson('GET', `/scopes/${encodeURIComponent(scopeId)}/acl`),

    async pushCipherChunk(scopeId, cipherHash, cipherBytes) {
      const res = await fetch(`${root}/scopes/${encodeURIComponent(scopeId)}/chunks/${cipherHash}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: cipherBytes,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Chunk upload failed (${res.status})`);
      return data;
    },

    /** Directly consumable by `CasStore.fetchFromPeers()`. */
    asFetchPeer() {
      return {
        id: peerId,
        hasChunk: async (hash) => {
          const res = await fetch(`${root}/chunks/${hash}`, { method: 'GET' });
          return res.ok;
        },
        fetchChunk: async (hash) => {
          const res = await fetch(`${root}/chunks/${hash}`);
          if (!res.ok) throw new Error(`Remote chunk ${hash} unavailable (${res.status})`);
          return Buffer.from(await res.arrayBuffer());
        },
      };
    },
  };
}

module.exports = { createSeedHttpServer, createHttpSeedClient, MAX_APPROVAL_BODY };
