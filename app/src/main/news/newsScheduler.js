'use strict';
/*
 * The fetch pipeline and its timers (plan 01 §5.4, §5.5). One module owns the round trip — fetch, parse,
 * sanitise, store — so the scheduler, the "check now" menu and the "on open, refresh stale sources" path all
 * run the same code. Concurrency is capped at 4, errors back off per source up to a day, and every store
 * write is guarded by the vault boundary so a switch mid-fetch can never land items in another vault's cache.
 */
const { capture } = require('../vaultBoundary');
const { fetchFeed } = require('./newsFetch');
const { parseFeed, sha } = require('./newsParse');
const { sanitize, textOf } = require('./newsSanitize');
const { readPage } = require('./newsPage');

const CONCURRENCY = 4;
const MAX_PER_SOURCE = 500;
const MIN_MS = 5 * 60 * 1000;
const MAX_MS = 24 * 3600 * 1000;

function intervalMs(every, refresh) {
  const scale = { m: 60000, h: 3600000, d: 86400000 };
  for (const value of [every, refresh]) {
    const m = /^(\d+)([mhd])$/.exec(value || '');
    if (m) return Math.min(MAX_MS, Math.max(MIN_MS, Number(m[1]) * scale[m[2]]));
  }
  return 30 * 60 * 1000;
}

const jitter = (ms) => ms * (0.9 + Math.random() * 0.2);

/** Create the news pipeline for one vault. `collectSources` → `[{ set, path, url, feed, title, every, images, muted }]`. */
function newsScheduler({ store, vault, collectSources, onChanged = () => {}, allowLocal = false }) {
  let timer = null;
  const readFetch = (key) => store.readJson(`fetch/${key}`).then((v) => v || {}).catch(() => ({}));
  const writeFetch = (key, value) => store.writeJson(`fetch/${key}`, value).catch(() => {});
  const readItems = (key) => store.readJson(`items/${key}`).then((v) => v || {}).catch(() => ({}));
  const readState = () => store.readJson('state').then((v) => v || {}).catch(() => ({}));

  /** Sanitise and normalise parsed items, capping each text field. */
  function clean(items, source) {
    return items.map((item) => ({ item, summary: sanitize(item.summaryHtml) })).map(({ item, summary }) => ({
      id: String(item.id || '').slice(0, 200),
      title: String(item.title || '').slice(0, 1000),
      link: item.link || '',
      published: item.published || 0,
      author: item.author || '',
      summary,
      summaryText: textOf(summary),
      image: item.image,
      source: { url: source.feed || source.url, title: source.title || '', set: source.path },
    }));
  }

  /** Check one source: fetch, parse, sanitise, store. Returns `{ source, added }`. */
  async function checkOne(source) {
    const key = sha(source.feed || source.url);
    const url = source.feed || source.url;
    const start = Date.now();
    const prior = await readFetch(key);
    const website = source.watch === 'page' && source.pattern;
    const interval = Math.max(website ? 3600000 : MIN_MS, intervalMs(source.every, source.refresh));
    try {
      const changedPattern = website && prior.pattern !== source.pattern;
      const opts = { etag: changedPattern ? null : prior.etag, lastModified: changedPattern ? null : prior.lastModified, allowLocal };
      const res = website ? await readPage(source, opts) : await fetchFeed(url, opts);
      if (res.notModified) {
        await writeFetch(key, { ...prior, lastSuccess: start, lastError: '', nextCheck: start + jitter(interval), backoff: 0 });
        return { source, added: 0 };
      }
      const parsed = res.parsed || parseFeed(res.body, res.contentType);
      const incoming = clean(parsed.items, { ...source, title: parsed.title || source.title });
      const existing = (await readItems(key)).items || [];
      const byId = new Map(existing.map((i) => [i.id, i]));
      incoming.forEach((item, i) => {
        if (website && !item.published) item.published = byId.get(item.id)?.published || start - i;
        byId.set(item.id, item);
      });
      const merged = [...byId.values()].sort((a, b) => b.published - a.published).slice(0, MAX_PER_SOURCE);
      await store.writeJson(`items/${key}`, { url, title: parsed.title || source.title || '', items: merged });
      await writeFetch(key, { etag: res.etag, lastModified: res.lastModified, pattern: source.pattern, lastSuccess: start, lastError: '', nextCheck: start + jitter(interval), backoff: 0 });
      return { source, added: incoming.length };
    } catch (error) {
      const level = Math.min((prior.backoff || 0) + 1, 8);
      const base = Math.min(MAX_MS, interval * 2 ** level);
      await writeFetch(key, { ...prior, lastError: String(error?.message || error).slice(0, 200), nextCheck: start + jitter(base), backoff: level });
      return { source, added: 0, error: String(error?.message || error) };
    }
  }

  /** Run `tasks` at most `CONCURRENCY` at a time. */
  async function pool(tasks) {
    const results = [];
    let i = 0;
    async function worker() {
      while (i < tasks.length) {
        const task = tasks[i++];
        results.push(await task());
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tasks.length) }, worker));
    return results;
  }

  /** All sources across all sets, flattened and deduped by fetch address. */
  async function sources() {
    const list = await collectSources();
    const seen = new Set();
    return list.filter((s) => {
      const key = s.feed || s.url;
      if (!key || s.muted || seen.has(key)) return false; // a muted source is not fetched
      seen.add(key);
      return true;
    });
  }

  /** Check the sources that are due (or every source when `force`). */
  async function refresh({ force = false } = {}) {
    const now = Date.now();
    const all = await sources();
    const due = [];
    for (const source of all) {
      if (force) { due.push(source); continue; }
      const key = sha(source.feed || source.url);
      const state = await readFetch(key);
      if (!state.nextCheck || state.nextCheck <= now) due.push(source);
    }
    if (!due.length) return { checked: 0 };
    const before = capture(vault);
    const results = await pool(due.map((s) => () => checkOne(s)));
    if (vault.root === before.root && vault.generation === before.generation) onChanged();
    return { checked: results.length };
  }

  /** Force a check of the named addresses (or everything when none are named). */
  async function checkNow(urls) {
    const all = await sources();
    const want = urls && urls.length ? new Set(urls) : null;
    const targets = want ? all.filter((s) => want.has(s.feed || s.url)) : all;
    if (!targets.length) return { checked: 0 };
    const results = await pool(targets.map((s) => () => checkOne(s)));
    onChanged();
    return { checked: results.length };
  }

  /** The stored items for the sources of one set, newest first, annotated with read/saved/hidden state. */
  async function itemsFor(set) {
    const state = await readState();
    const out = [];
    for (const source of set.sources || []) {
      if (source.muted) continue; // muted: kept in the note, out of the river
      const key = sha(source.feed || source.url);
      const record = await readItems(key);
      for (const item of record.items || []) {
        const st = state[item.id] || {};
        out.push({ ...item, read: !!st.read, saved: !!st.saved, hidden: !!st.hidden, sourceTitle: record.title || source.title || source.url });
      }
    }
    for (const pin of set.pinned || []) {
      out.push({ id: `pin:${sha(pin.url)}`, title: pin.title, link: pin.url, published: 0, author: '', summary: [], summaryText: '', pinned: true, note: pin.note, added: pin.added, image: pin.image || null, sourceTitle: set.title, saved: false, read: false, hidden: false });
    }
    // Pinned links sit at the top of their set, then everything newest first.
    return out.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.published - a.published);
  }

  /** When each of `set`'s sources last worked, and what went wrong since: `{ [address]: { lastSuccess, lastError } }`. */
  async function statusOf(set) {
    const out = {};
    for (const source of set.sources || []) {
      const address = source.feed || source.url;
      const { lastSuccess = 0, lastError = '' } = await readFetch(sha(address));
      out[address] = { lastSuccess, lastError };
    }
    return out;
  }

  /** Mark one item (or a pin) as read / saved / hidden. */
  async function setState(itemId, patch) {
    const state = await readState();
    const next = { ...(state[itemId] || {}) };
    for (const [k, v] of Object.entries(patch)) next[k] = Boolean(v);
    state[itemId] = next;
    await store.writeJson('state', state);
    return next;
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => refresh().catch(() => {}), 5 * 60 * 1000);
    timer.unref?.();
  }
  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  return { refresh, checkNow, itemsFor, statusOf, setState, start, stop };
}

module.exports = { newsScheduler, intervalMs };
