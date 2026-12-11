/*
 * The news river (plan 01 §5.7): one card per item, newest first. A card shows the source with how long ago,
 * the headline in the prose face, two lines of summary, and a thumbnail on the right when images are on
 * (`item.thumb`, a re-encoded picture served by main as `integra-news:`). The summary is a sanitised node tree from
 * main, built here with DOM nodes — the page never sets innerHTML, so a hostile feed reaches it only as text and the
 * allowlisted few elements.
 */
import { el, icon } from './explorerItems.js';

/** `"3h ago"`, `"2d ago"`, `"now"` — as far as it matters in a river. */
export function ago(ms) {
  if (!ms) return '—';
  const d = Date.now() - ms;
  const m = Math.floor(d / 60000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const days = Math.floor(h / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** Build the sanitised node tree as DOM inside `host` (strings and `{t, a?, c}`). */
export function richText(host, nodes) {
  const append = (parent, list) => {
    for (const n of list || []) {
      if (typeof n === 'string') { parent.append(document.createTextNode(n)); continue; }
      if (n.t === 'br') { parent.append(el('br')); continue; }
      const node = el(n.t);
      if (n.t === 'a' && n.a?.href) {
        node.href = n.a.href;
        node.target = '_blank';
        node.rel = 'noreferrer noopener';
        node.addEventListener('click', (e) => { e.preventDefault(); window.open(node.href); });
      }
      append(node, n.c);
      parent.append(node);
    }
  };
  append(host, nodes);
}

/** One card: source and age, headline, two lines of summary, and the thumbnail on the right when there is one. */
export function itemCard(item, { onOpen, onMenu }) {
  const card = el('article', `news-item${item.read ? ' is-read' : ''}${item.pinned ? ' is-pinned' : ''}`);
  card.tabIndex = 0;
  card.dataset.id = item.id;
  const head = el('div', 'news-item-head');
  if (item.pinned) head.append(icon('pin', 'news-pin'));
  if (item.icon) {
    const mark = el('img', 'news-site'); mark.alt = ''; mark.loading = 'lazy';
    mark.addEventListener('error', () => mark.remove()); // no icon on that site: the name stands alone
    mark.src = item.icon; head.append(mark);
  }
  head.append(el('span', 'news-source', item.sourceTitle || ''));
  if (item.published) head.append(el('span', 'news-when', ago(item.published)));
  const title = el('h3', 'news-title', item.title || '(untitled)');
  const summary = el('div', 'news-summary');
  richText(summary, item.summary);
  const text = el('div', 'news-item-text');
  text.append(head, title, summary);
  if (item.note) text.append(el('div', 'news-note', item.note));
  card.append(text);
  if (item.thumb) {
    const img = el('img', 'news-thumb'); img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
    img.addEventListener('error', () => img.remove()); // no picture after all: the text takes the row
    img.src = item.thumb;
    card.append(img);
  }
  card.addEventListener('click', (e) => {
    if (e.target.closest('a')) return;
    if (e.metaKey || e.ctrlKey) window.open(item.link);
    else onOpen(item);
  });
  card.addEventListener('contextmenu', (e) => { e.preventDefault(); onMenu(e, item); });
  return card;
}

/** The filtered river of items, replaced in `host`. Returns the count shown. */
export function renderRiver(host, items, { filter = 'all', search = '', onOpen, onMenu } = {}) {
  const q = search.trim().toLowerCase();
  const rows = items.filter((item) => {
    if (item.hidden) return false;
    if (filter === 'unread' && item.read) return false;
    if (filter === 'saved' && !item.saved) return false;
    if (q && ![item.title, item.sourceTitle, item.summaryText].join(' ').toLowerCase().includes(q)) return false;
    return true;
  });
  host.replaceChildren(...rows.map((item) => itemCard(item, { onOpen, onMenu })));
  return rows.length;
}
