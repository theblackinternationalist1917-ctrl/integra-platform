'use strict';
/*
 * The window's calls for the newsfeed (plan 01 §5.4), behind ipcSecurity like every channel. Sets are vault
 * notes read and written through the storage seam; the cache lives in a per-vault store (newsStore.js) that is
 * recreated when the vault switches, so nothing ever lands in another vault's cache. `INTEGRA_NEWS_ALLOW_LOCAL=1`
 * is the bench's loopback switch, read here in main; the shipped app never sets it.
 */
const fs = require('node:fs/promises');
const { newsStore } = require('./newsStore');
const { newsSets } = require('./newsSets');
const { newsScheduler } = require('./newsScheduler');
const { discover } = require('./newsDiscover');
const { newsThumbs } = require('./newsThumbs');
const { opmlSources } = require('./newsOpml');
const { saveArticle } = require('./newsArticles');
const { chooseList } = require('./newsModel');
const { patternOf } = require('./newsPage');
const { capture, assertCurrent } = require('../vaultBoundary');

function registerNews({ ipcMain, vault, index, userData, dialog = null, getWindow = () => null, saveFolder = async () => '', onChanged = () => {}, background = false }) {
  const sets = newsSets({ vault, index });
  const allowLocal = process.env.INTEGRA_NEWS_ALLOW_LOCAL === '1';
  const thumbs = newsThumbs({ allowLocal });
  /** Each item gets `thumb` and `icon` (page addresses) when its source has images on: both contact the site. */
  const pictured = (set, items) => {
    const off = new Set((set.sources || []).filter((s) => s.images === false).map((s) => s.feed || s.url));
    return items.map((item) => {
      if (off.has(item.source?.url)) return { ...item, thumb: null, icon: null };
      return { ...item, thumb: item.image ? thumbs.urlFor(item.image) : null, icon: thumbs.iconFor(item.link || item.source?.url) };
    });
  };

  // The cache and scheduler are per vault; rebuilt when the vault switches (vault.generation moves).
  let current = null;
  function scheduler() {
    if (!current || current.generation !== vault.generation) {
      current?.scheduler.stop(); // the last vault's timer must not keep filling that vault's cache
      const store = newsStore({ vault, userData });
      const sched = newsScheduler({
        store,
        vault,
        allowLocal,
        onChanged,
        collectSources: async () => {
          const list = await sets.list();
          return list.flatMap(set => set.sources.map(s => ({ ...s, set: set.path, path: set.path, refresh: set.refresh })));
        },
      });
      sched.start();
      current = { generation: vault.generation, scheduler: sched };
    }
    return current.scheduler;
  }
  const backgroundTimer = background ? setInterval(() => {
    if (!vault.isOpen) { current?.scheduler.stop(); current = null; }
    else if (current?.generation !== vault.generation) scheduler().refresh().catch(() => {});
  }, 30000).unref() : null;

  ipcMain.handle('news:sets', async () => (vault.isOpen ? sets.list() : []));
  ipcMain.handle('news:createSet', async (_e, { title } = {}) => sets.create(title));
  ipcMain.handle('news:discover', async (_e, { urls } = {}) => discover(Array.isArray(urls) ? urls : [], { allowLocal, choose: chooseList }));
  ipcMain.handle('news:addSources', async (_e, { set, sources } = {}) => {
    const owner = capture(vault);
    const list = (Array.isArray(sources) ? sources : []).slice(0, 500).map(cleanSource);
    if (!list.length) throw new Error('Choose a source to follow');
    const target = set || await sets.following();
    assertCurrent(vault, owner);
    const done = await sets.addSources(target, list);
    assertCurrent(vault, owner);
    await scheduler().checkNow(list.map(source => source.feed || source.url));
    return done;
  });
  ipcMain.handle('news:addPin', async (_e, { set, title, url, note } = {}) => sets.addPin(set, { title: String(title || ''), url: String(url || ''), note: String(note || ''), added: new Date().toISOString().slice(0, 10) }));
  ipcMain.handle('news:removeSource', async (_e, { set, url } = {}) => sets.removeSource(set, String(url || '')));
  ipcMain.handle('news:renameSource', async (_e, { set, url, title } = {}) => sets.renameSource(set, String(url || ''), String(title || '')));
  /** A set's sources with when each last worked and its last error, for the list of sets. */
  ipcMain.handle('news:sources', async (_e, { path } = {}) => {
    if (!vault.isOpen) return [];
    const set = await sets.read(path);
    const status = await scheduler().statusOf(set);
    return (set.sources || []).map((s) => ({ title: s.title, url: s.url, feed: s.feed, watch: s.watch, every: s.every || null, images: s.images !== false, muted: Boolean(s.muted), ...status[s.feed || s.url] }));
  });
  ipcMain.handle('news:saveNote', async (_e, { item } = {}) => {
    const done = await saveArticle({ vault, index, item: item || {}, folder: await saveFolder(), allowLocal });
    if (item?.id) await scheduler().setState(String(item.id), { saved: true });
    if (!done.existed) { const w = getWindow(); if (w && !w.isDestroyed()) w.webContents.send('vault:changed'); } // the tree shows the new note
    return done;
  });
  // Only the keys the view changes, with values that cannot break the note's line format.
  const SOURCE_KEYS = { muted: /^(yes|no)$/, images: /^(on|off)$/, every: /^\d{1,4}[mhd]$/ };
  ipcMain.handle('news:setSourceKey', async (_e, { set, url, key, value } = {}) => {
    if (!SOURCE_KEYS[key] || (value !== undefined && value !== null && !SOURCE_KEYS[key].test(String(value)))) throw new Error('That cannot be set on a source');
    return sets.setSourceKey(set, String(url || ''), key, value ?? undefined);
  });
  ipcMain.handle('news:items', async (_e, { path } = {}) => {
    if (!vault.isOpen) return [];
    const sched = scheduler();
    if (path) { const set = await sets.read(path); return pictured(set, await sched.itemsFor(set)); }
    const all = await sets.list();
    const merged = [];
    for (const set of all) merged.push(...pictured(set, await sched.itemsFor(set)));
    return merged.sort((a, b) => b.published - a.published);
  });
  ipcMain.handle('news:checkNow', async (_e, { urls } = {}) => scheduler().checkNow(Array.isArray(urls) ? urls : []));
  ipcMain.handle('news:refresh', async () => scheduler().refresh());
  ipcMain.handle('news:importFeeds', async () => {
    const picked = await dialog.showOpenDialog(getWindow(), { title: 'Import feeds', properties: ['openFile'], filters: [{ name: 'Feed lists (OPML)', extensions: ['opml', 'xml'] }] });
    if (picked.canceled || !picked.filePaths[0]) return null;
    const file = picked.filePaths[0];
    if ((await fs.stat(file)).size > 2 * 1024 * 1024) throw new Error('That feed list is larger than 2 MB');
    return opmlSources(await fs.readFile(file, 'utf8'));
  });
  ipcMain.handle('news:markItem', async (_e, { id, patch } = {}) => scheduler().setState(String(id || ''), patch || {}));

  return { scheduler, thumbs: thumbs.handle, stop() { clearInterval(backgroundTimer); current?.scheduler.stop(); } };
}

function sourceUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Choose a web link'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Choose a public website or feed');
  return url.href.replaceAll('(', '%28').replaceAll(')', '%29').replaceAll('·', '%C2%B7');
}

function cleanSource(source) {
  const url = sourceUrl(source?.url);
  const title = String(source.title || new URL(url).hostname).replace(/[[\]\r\n]/g, ' ').trim().slice(0, 120);
  const every = /^\d+[mhd]$/.test(source.every || '') ? source.every : undefined;
  const tag = typeof source.tag === 'string' ? source.tag.replace(/[·\r\n]/g, ' ').trim().slice(0, 120) : undefined;
  const options = { every, tag, muted: typeof source.muted === 'boolean' ? source.muted : undefined };
  if (source.watch === 'page') {
    const { row, link, title: label, date } = patternOf(source.pattern);
    return { title, url, watch: 'page', pattern: JSON.stringify({ row, link, title: label, date }), images: false, ...options };
  }
  return { title, url, feed: sourceUrl(source.feed || url), images: source.images, ...options };
}

module.exports = { registerNews };
