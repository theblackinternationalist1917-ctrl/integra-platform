/*
 * The News centre view (plan 01 §5.7), content first and shaped like Atlas and Goals:
 *
 *                        ‹ Climate & extraction                — the centred crumb slides to the list of sets
 *   [ All · Unread · Saved ]                   Search    +     — one control row, as wide as the river
 *   the river of cards (newsRiver.js), or, with nothing yet, only "Paste a link" and "Import feeds…"
 *
 * Clicking an item opens it in Integra's browser pane, beside the river (both views are in the 'reading' group, and
 * news.css splits the centre when both are open); ⌘-click opens it in the default browser. New items that arrive
 * while you read do not move the river: a pill says how many, and brings you up to them.
 */
import { bookmarkButton, bookmarkKey } from './bookmarks.js';
import { el } from './explorerItems.js';
import { menu } from './contextMenu.js';
import { centreViews } from './centreViews.js';
import { renderRiver } from './newsRiver.js';
import { renderSets, ask } from './newsSets.js';
import { addDialog } from './newsAdd.js';
import { itemMenu, sourceMenu } from './newsMenus.js';
import { vaultActions } from './newsActions.js';
import { plainError } from './dom.js';

const LAST = 'integra:news:last';
const FILTERS = [['all', 'All'], ['unread', 'Unread'], ['saved', 'Saved']];
const NOTHING = { all: 'No matches', unread: 'Nothing unread', saved: 'Nothing saved' };

export function newsView({ api, section, setStatus }) {
  const crumb = el('button', 'news-crumb'); crumb.type = 'button';
  const crumbText = el('span', 'news-crumb-text');
  crumb.append(el('span', 'news-crumb-arrow', '‹'), crumbText);
  let bookmarkTarget = null;
  const bookmark = bookmarkButton(() => bookmarkTarget);
  const bar = el('div', 'news-bar'); bar.append(crumb, bookmark);

  const filters = el('div', 'news-filters'); filters.setAttribute('role', 'group');
  const pills = Object.fromEntries(FILTERS.map(([id, label]) => {
    const b = el('button', 'news-filter', label); b.type = 'button'; b.dataset.filter = id;
    b.addEventListener('click', () => { filter = id; draw(); }); filters.append(b); return [id, b];
  }));
  const search = el('input', 'news-search'); search.type = 'search'; search.placeholder = 'Search'; search.setAttribute('aria-label', 'Search news');
  const add = el('button', 'news-add-button', '+'); add.type = 'button'; add.title = 'Follow a link'; add.setAttribute('aria-label', add.title);
  const right = el('div', 'news-controls-end'); right.append(search, add);
  const controls = el('div', 'news-controls'); controls.append(filters, right);

  const river = el('div', 'news-river');
  const fresh = el('button', 'news-fresh'); fresh.type = 'button'; fresh.hidden = true;
  const nothing = el('div', 'news-nothing');
  const paste = el('input', 'news-paste'); paste.type = 'url'; paste.placeholder = 'Paste a website or feed link'; paste.setAttribute('aria-label', 'Paste a link');
  const importButton = el('button', 'news-import', 'Import feeds…'); importButton.type = 'button';
  const empty = el('div', 'news-empty'); empty.append(paste, importButton);
  const feedPage = el('div', 'news-page news-feed'); feedPage.append(controls, fresh, river, nothing, empty);
  const listPage = el('div', 'news-page news-sets');
  const pages = el('div', 'news-pages'); pages.append(listPage, feedPage);
  section.append(bar, pages);

  const addPanel = addDialog(section, { api, sets: () => sets, setStatus, onChanged: (path) => open(path) });

  let sets = [];
  let active = 'all';
  let filter = 'all';
  let items = [];

  /** 'feed' or 'sets': the crumb slides between the river and the list of sets. */
  function page(name) {
    bookmarkTarget = name === 'feed' && active !== 'all' ? { path: bookmarkKey('news', active), title: sets.find(s => s.path === active)?.title || 'News' } : null;
    bookmark.hidden = !bookmarkTarget; bookmark.refreshBookmark();
    section.dataset.page = name;
    feedPage.inert = name !== 'feed'; listPage.inert = name !== 'sets';
    crumb.setAttribute('aria-label', name === 'feed' ? 'All feed sets' : 'Back to the news');
    crumbText.textContent = name === 'sets' ? 'Feed sets' : active === 'all' ? (sets.length ? 'All sets' : 'News') : (sets.find((s) => s.path === active)?.title || 'News');
  }

  function draw() {
    FILTERS.forEach(([id]) => pills[id].classList.toggle('is-on', filter === id));
    const none = items.length === 0;
    empty.hidden = !none; controls.hidden = none; river.hidden = none;
    const shown = none ? 0 : renderRiver(river, items, { filter, search: search.value, onOpen: openArticle, onMenu: onItemMenu });
    nothing.hidden = none || shown > 0;
    nothing.textContent = search.value.trim() ? 'No matches' : NOTHING[filter];
  }

  /** Choose the active set from `path` ('all', a set path, or a path that no longer exists). */
  function choose(path) {
    if (path !== 'all' && sets.some((s) => s.path === path)) return path;
    return sets.length === 1 ? sets[0].path : 'all';
  }

  /** Show `path`'s river. `stay` (a background nudge) re-reads without moving off the list of sets. */
  async function open(path = active, { stay = false } = {}) {
    try {
      sets = await api.news.sets().catch(() => []);
      active = choose(path);
      try { localStorage.setItem(LAST, active); } catch { /* this session only */ }
      const before = stay ? new Set(items.map((i) => i.id)) : null;
      const next = await api.news.items(active === 'all' ? {} : { path: active });
      const arrived = before ? next.filter((i) => !before.has(i.id) && !i.hidden).length : 0;
      // Reading further down: keep the card at the top of the view where it is, and say what arrived above it.
      const anchor = arrived && river.scrollTop > 0 ? [...river.querySelectorAll('.news-item')].find((c) => c.offsetTop + c.offsetHeight > river.scrollTop) : null;
      const offset = anchor ? anchor.offsetTop - river.scrollTop : 0;
      items = next;
      draw();
      if (anchor) {
        const again = river.querySelector(`.news-item[data-id="${CSS.escape(anchor.dataset.id)}"]`);
        if (again) river.scrollTop = again.offsetTop - offset;
        fresh.textContent = `${arrived} new`; fresh.hidden = false;
      } else if (!stay) fresh.hidden = true;
      if (stay && section.dataset.page === 'sets') await showSets(); else page('feed');
      if (!stay) api.news.refresh().catch(() => {}); // stale sources refresh while the view reads the cache
    } catch (e) { setStatus(String(e?.message || e)); }
  }

  async function showSets() {
    const all = await api.news.items({}).catch(() => []);
    const unread = { all: 0 };
    for (const item of all) if (!item.read && !item.hidden) { unread.all += 1; unread[item.source?.set] = (unread[item.source?.set] || 0) + 1; }
    const sources = Object.fromEntries(await Promise.all(sets.map(async (set) => [set.path, await api.news.sources({ path: set.path }).catch(() => [])])));
    renderSets(listPage, { sets, unread, sources, active, onOpen: (path) => open(path), onNew: newSet, onSetMenu: setMenu, onSourceMenu });
    page('sets');
  }

  /** Change a source in its set's note, then show the list again as it now is. */
  const edit = async (run) => { try { await run(); await open(active, { stay: true }); } catch (e) { setStatus(plainError(e)); } };
  function onSourceMenu(event, source, set) {
    const key = (k, value) => edit(() => api.news.setSourceKey({ set: set.path, url: source.url, key: k, value }));
    sourceMenu(event, source, {
      onRename: async () => { const title = await ask(listPage.querySelector('.news-set-list') || listPage, 'Rename source', source.title); if (title && title !== source.title) await edit(() => api.news.renameSource({ set: set.path, url: source.url, title })); },
      onCheckNow: () => edit(() => api.news.checkNow({ urls: [source.feed || source.url] })),
      onImages: (on) => key('images', on ? 'on' : 'off'),
      onEvery: (value) => key('every', value),
      onMute: (on) => key('muted', on ? 'yes' : undefined),
      onRemove: () => edit(() => api.news.removeSource({ set: set.path, url: source.url })),
    });
  }

  function setMenu(event, set) {
    menu(event.clientX, event.clientY, [
      { label: 'Check now', run: async () => { try { await api.news.checkNow({ urls: set.sources.map((s) => s.feed || s.url) }); await open(set.path); } catch (e) { setStatus(String(e?.message || e)); } } },
    ]);
  }

  async function openArticle(item) {
    if (!item.link) return;
    if (!item.read) { item.read = true; api.news.markItem({ id: item.id, patch: { read: true } }).catch(() => {}); draw(); }
    if (!centreViews.get('browser')?.isOpen()) await centreViews.open('browser'); // beside the river (news.css)
    try { await api.browser.go(item.link); } catch (e) { setStatus(String(e?.message || e)); }
  }

  const mark = (item, key) => { item[key] = !item[key]; api.news.markItem({ id: item.id, patch: { [key]: item[key] } }).catch(() => {}); draw(); };
  const sourceChange = async (item, run) => { if (!item.source?.set) return; try { await run(item.source); await open(active); } catch (e) { setStatus(String(e?.message || e)); } };

  async function onItemMenu(event, item) {
    const more = await vaultActions({ api, setStatus, onSaved: (it) => { it.saved = true; draw(); } });
    itemMenu(event, item, {
      ...more,
      open: openArticle,
      openOutside: (it) => window.open(it.link),
      toggleSaved: (it) => mark(it, 'saved'),
      copy: (it) => navigator.clipboard.writeText(it.link).then(() => setStatus('Link copied')),
      toggleHidden: (it) => mark(it, 'hidden'),
      mute: (it) => sourceChange(it, (s) => api.news.setSourceKey({ set: s.set, url: s.url, key: 'muted', value: 'yes' })),
      removeSource: (it) => sourceChange(it, (s) => api.news.removeSource({ set: s.set, url: s.url })),
    });
  }

  async function newSet() {
    const title = await ask(listPage.querySelector('.news-set-list') || listPage, 'New feed set', '');
    if (!title) return;
    try { const made = await api.news.createSet({ title }); await open(made.path); }
    catch (e) { setStatus(String(e?.message || e)); }
  }

  async function importFeeds() {
    try {
      const sources = await api.news.importFeeds();
      if (sources?.length) addPanel.open(active, { sources });
      else if (sources) setStatus('No feeds in that file');
    } catch (e) { setStatus(String(e?.message || e)); }
  }

  crumb.addEventListener('click', () => (section.dataset.page === 'sets' ? page('feed') : showSets()));
  add.addEventListener('click', () => addPanel.open(active));
  paste.addEventListener('keydown', (e) => { if (e.key === 'Enter' && paste.value.trim()) { addPanel.open(active, { urls: [paste.value.trim()] }); paste.value = ''; } });
  paste.addEventListener('paste', (e) => { const text = e.clipboardData?.getData('text').trim(); if (text) { e.preventDefault(); addPanel.open(active, { urls: text.split(/\s+/) }); } });
  importButton.addEventListener('click', importFeeds);
  search.addEventListener('input', draw);
  fresh.addEventListener('click', () => { fresh.hidden = true; river.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); });
  river.addEventListener('scroll', () => { if (river.scrollTop < 8) fresh.hidden = true; }, { passive: true });

  // J/K move through the river, S saves, M toggles read, O or Enter opens (plan 01 §5.7).
  river.addEventListener('keydown', (e) => {
    const key = e.key.toLowerCase();
    const cards = [...river.querySelectorAll('.news-item')];
    const i = cards.indexOf(document.activeElement);
    if (key === 'enter' && (e.metaKey || e.ctrlKey) && i >= 0) { e.preventDefault(); window.open(items.find((x) => x.id === cards[i].dataset.id)?.link); return; }
    if (!['j', 'k', 'o', 's', 'm', 'enter'].includes(key) || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    if (key === 'j' || key === 'k') { cards[i < 0 ? 0 : Math.min(cards.length - 1, Math.max(0, i + (key === 'j' ? 1 : -1)))]?.focus(); return; }
    const item = i < 0 ? null : items.find((x) => x.id === cards[i].dataset.id);
    if (!item) return;
    if (key === 'o' || key === 'enter') openArticle(item);
    else mark(item, key === 's' ? 'saved' : 'read');
  });

  page('feed');
  return {
    async show(path = null) {
      let last = null; try { last = localStorage.getItem(LAST); } catch { /* none */ }
      await open(path || last || 'all');
    },
    /** A nudge (new items, a hand edit to a set note): re-read in place. */
    refresh() { return open(active, { stay: true }); },
    hide() { addPanel.close(); },
    reset() { sets = []; items = []; active = 'all'; page('feed'); draw(); },
  };
}
