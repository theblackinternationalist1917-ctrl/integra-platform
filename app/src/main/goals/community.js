'use strict';
/*
 * Community plans, the way Obsidian lists community plugins: a public GitHub repository is the
 * whole hub. It holds the plan files (plans/<id>.integraplan) and an index of them
 * (community-plans.json) that its own workflow rebuilds after every reviewed pull request. An
 * author publishes by uploading one file there on GitHub's website, which proposes it for review;
 * their GitHub account is who made it. Integra only ever reads.
 *
 * Unlike Obsidian's list, each entry pins the SHA-256 of its file: a plan cannot change after its
 * review without another review, and a download that does not match is refused. The same pins let
 * a plan file shared directly be recognised as a reviewed hub plan — or as one that was removed.
 *
 * Every request goes to the one registry base, for its index or for a path under plans/ that the
 * index names; nothing in the index can point anywhere else. For tests, `INTEGRA_PLAN_HUB`
 * (owner/repo) names another hub and `INTEGRA_PLAN_REGISTRY` another base to read it from.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { constants } = require('node:fs');
const { openNoFollow } = require('../noFollow');

/** The hub: github.com/<owner>/<repo>. Empty until the repository exists. */
const HUB = { owner: 'theblackinternationalist1917-ctrl', repo: 'integra-plans', branch: 'main' };
const INDEX = 'community-plans.json';
const FORMAT = 'integra.community';
const MB = 1024 * 1024;
const LIMITS = { index: 8 * MB, plan: 25 * MB, plans: 5000, removed: 5000 };
const FILE = /^plans\/[a-z0-9][a-z0-9-]{1,62}\.integraplan$/;
const SHA = /^[0-9a-f]{64}$/;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

const str = (value, limit) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, limit) : '');
const count = (value) => (Number.isInteger(value) && value >= 0 && value < 1e6 ? value : 0);
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/** The hub's repository, or null when this build has none. */
function hubOf(env = process.env) {
  const named = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(env.INTEGRA_PLAN_HUB || '');
  if (named) return { owner: named[1], repo: named[2], branch: 'main' };
  return HUB.owner ? HUB : null;
}

/** Where the hub is read from, or null when this build has none. */
function registryBase(env = process.env) {
  if (env.INTEGRA_PLAN_REGISTRY) return env.INTEGRA_PLAN_REGISTRY.replace(/\/?$/, '/');
  const hub = hubOf(env);
  return hub ? `https://raw.githubusercontent.com/${hub.owner}/${hub.repo}/${hub.branch}/` : null;
}

/** The hub's page, and where an author uploads a plan for review: GitHub's own upload page, into plans/. */
const hubPage = (env = process.env) => { const h = hubOf(env); return h ? `https://github.com/${h.owner}/${h.repo}` : null; };
const uploadPage = (env = process.env) => { const h = hubOf(env); return h ? `https://github.com/${h.owner}/${h.repo}/upload/${h.branch}/plans` : null; };

/** The index, rebuilt from its type and limits; entries that do not fit are left out. */
function cleanIndex(raw) {
  if (!raw || typeof raw !== 'object' || raw.format !== FORMAT || !Array.isArray(raw.plans)) throw new Error('The community list is damaged');
  const seen = new Set();
  const plans = [];
  for (const p of raw.plans.slice(0, LIMITS.plans)) {
    if (!p || typeof p !== 'object' || typeof p.file !== 'string' || !FILE.test(p.file) || !SHA.test(p.sha256 || '')) continue;
    const id = p.file.slice(6, -12);
    if (seen.has(id) || !LOGIN.test(p.author || '')) continue;
    seen.add(id);
    plans.push({
      id, file: p.file, sha256: p.sha256, author: p.author, bytes: count(p.bytes),
      title: str(p.title, 200) || id, summary: str(p.summary, 600),
      goals: count(p.goals), sets: count(p.sets), files: count(p.files), sources: count(p.sources),
      ai: p.ai === true, offline: p.offline === true,
      added: str(p.added, 10), updated: str(p.updated, 10),
    });
  }
  const removed = (Array.isArray(raw.removed) ? raw.removed : []).slice(0, LIMITS.removed)
    .filter((r) => r && SHA.test(r.sha256 || '')).map((r) => ({ sha256: r.sha256, title: str(r.title, 200), reason: str(r.reason, 300) || 'no reason given' }));
  return { plans, removed, updated: str(raw.updated, 30) };
}

/** A body read with a ceiling, whatever the server says its length is. */
async function readCapped(response, limit, what) {
  const declared = Number(response.headers.get('content-length'));
  if (declared > limit) throw new Error(`${what} is larger than ${Math.round(limit / MB)} MB`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error(`${what} is larger than ${Math.round(limit / MB)} MB`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * The hub as Integra knows it: the index, fetched when asked and kept for when offline.
 * `cacheDir` is Integra's goals folder; `fetch` and `env` are for tests.
 */
function community({ cacheDir, fetch = globalThis.fetch, env = process.env }) {
  const cacheFile = path.join(cacheDir, 'community.json');
  let known = null; // {plans, removed, updated, fetchedAt, etag}

  async function cached() {
    if (known) return known;
    let handle;
    try {
      handle = await openNoFollow(cacheFile, constants.O_RDONLY | constants.O_NONBLOCK);
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > LIMITS.index) throw new Error('Invalid community cache');
      const raw = JSON.parse(await handle.readFile('utf8'));
      known = { ...cleanIndex({ ...raw, format: FORMAT }), etag: str(raw.etag, 512), fetchedAt: count(raw.fetchedAt) };
    } catch { known = null; }
    finally { await handle?.close(); }
    return known;
  }

  async function get(url, limit, what, headers = {}) {
    const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (response.status === 304) return { unchanged: true };
    if (!response.ok) throw new Error(response.status === 404 ? `${what} was not found on the hub` : `The hub answered ${response.status}`);
    return { bytes: await readCapped(response, limit, what), etag: response.headers.get('etag') || '' };
  }

  /** The list, fresh if the hub can be reached; otherwise the last one seen, marked stale. */
  async function list() {
    const base = registryBase(env);
    if (!base) return { ok: false, reason: 'The community hub is not set up in this copy of Integra yet.' };
    const before = await cached();
    try {
      const got = await get(base + INDEX, LIMITS.index, 'The community list', before?.etag ? { 'If-None-Match': before.etag } : {});
      if (!got.unchanged) {
        known = { ...cleanIndex(JSON.parse(got.bytes.toString('utf8'))), etag: got.etag, fetchedAt: Date.now() };
        await fs.mkdir(cacheDir, { recursive: true });
        const temp = `${cacheFile}.${crypto.randomUUID()}.tmp`;
        try {
          await fs.writeFile(temp, JSON.stringify(known), { mode: 0o600, flag: 'wx' });
          await fs.rename(temp, cacheFile);
        } finally { await fs.rm(temp, { force: true }); }
      }
      return { ok: true, ...view(known), stale: false, hub: hubPage(env) };
    } catch (e) {
      if (before) return { ok: true, ...view(before), stale: true, reason: plain(e), hub: hubPage(env) };
      return { ok: false, reason: `The community hub could not be reached: ${plain(e)}` };
    }
  }
  const view = (index) => ({ plans: index.plans, updated: index.updated });
  const plain = (e) => (e?.name === 'TimeoutError' ? 'it took too long to answer' : e?.message || String(e));

  /** One listed plan's file, only if it is exactly the file that was reviewed. */
  async function download(id) {
    const base = registryBase(env);
    const entry = (await cached())?.plans.find((p) => p.id === id);
    if (!base || !entry) throw new Error('That plan is no longer listed');
    const { bytes } = await get(base + entry.file, LIMITS.plan, `“${entry.title}”`);
    if (sha256(bytes) !== entry.sha256) throw new Error(`“${entry.title}” is not the file that was reviewed, so it was not added`);
    return { bytes, entry };
  }

  /** What the hub says about a file's bytes: a listed plan, a removed one, or nothing. */
  async function recognise(bytes) {
    const index = await cached();
    if (!index) return null;
    const hash = sha256(bytes);
    const removed = index.removed.find((r) => r.sha256 === hash);
    if (removed) return { removed: true, ...removed };
    const listed = index.plans.find((p) => p.sha256 === hash);
    return listed ? { listed: true, ...listed } : null;
  }

  return { list, download, recognise };
}

/** A plan title as a hub file name: `plans/<this>.integraplan`. */
const slug = (title) => (String(title || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'plan').padEnd(2, '-');

module.exports = { community, cleanIndex, readCapped, registryBase, hubOf, uploadPage, hubPage, slug, sha256, HUB, LIMITS, FILE };
