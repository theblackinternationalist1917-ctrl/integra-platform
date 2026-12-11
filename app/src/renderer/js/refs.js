/*
 * References in rendered Markdown (plan 07, section 5.3). A reference is an ordinary link: an
 * integra:// address, or a [[wikilink]] on a line of its own. A line holding only one becomes a
 * row — glyph, title, where it lives, a line of excerpt — and every integra:// link opens its
 * item when clicked. Main (refs/registry.js) decides what each one is and whether it may be seen;
 * a reference that cannot be shown keeps its own words and gives one short reason.
 */
import { el, icon } from './explorerItems.js';
import { hoverRefs } from './refsHover.js';

const ADDRESS = /^integra:\/\/open\/(?:plan|course|quicknote|mail|chat|person)\/[A-Za-z0-9_\-/%#=:.,!?&]{1,1100}$/;
const WIKILINK = /^\[\[([^\]|#][^\]|]*?)(?:\|([^\]]+))?\]\]$/;
const REASON = { elsewhere: 'Not on this computer', none: 'No access', missing: 'Deleted' };
const GLYPH = { note: 'note', pdf: 'pdf', sheet: 'file', slides: 'file', doc: 'file', folder: 'folder', plan: 'list', card: 'list', course: 'note', web: 'file', quicknote: 'pencil' };
const BATCH = 100;

let opener = null;
/** `fn(target)` shows what main's `refs:open` answered with ({ view, args }). */
export const setRefOpener = (fn) => { opener = fn; };

let finder = null, finderApi = null;

export const isRefHref = (href) => typeof href === 'string' && ADDRESS.test(href);

/** The references in a text, in order: `{ ref, label, from, to }` for wikilinks and integra:// links. */
export function parseRefs(text) {
  const out = [];
  for (const m of String(text).matchAll(/!?\[\[([^\]|#][^\]|]*?(?:#[^\]|]*)?)(?:\|([^\]]+))?\]\]|!?\[([^\]]*)\]\((integra:\/\/open\/[^)\s]+)\)/g)) {
    if (m[1]) out.push({ ref: m[1], label: m[2] || m[1].replace(/#.*/, ''), from: m.index, to: m.index + m[0].length, wiki: true });
    else if (isRefHref(m[4])) out.push({ ref: m[4], label: m[3], from: m.index, to: m.index + m[0].length });
  }
  return out;
}

/** The one reference a block holds and nothing else, or null. */
function lone(block) {
  const link = block.querySelector(':scope > a[data-ref]');
  const rest = [...block.childNodes].filter((n) => n !== link && !(n.nodeType === 3 && !n.textContent.trim()) && !(n.nodeName === 'UL' || n.nodeName === 'OL'));
  if (link && !rest.length) return { ref: link.getAttribute('href'), label: link.textContent, embed: link.hasAttribute('data-embed') };
  const text = block.firstChild && block.childNodes.length === 1 && block.firstChild.nodeType === 3 ? block.textContent.trim() : '';
  const w = WIKILINK.exec(text);
  return w ? { ref: w[1], label: w[2] || w[1].replace(/#.*/, '') } : null;
}

function rowOf(label, embed) {
  const row = el('span', `ref-row${embed ? ' ref-card' : ''} is-loading`);
  row.tabIndex = 0; row.setAttribute('role', 'link');
  row.append(icon('file', 'ex-icon ref-glyph'), el('span', 'ref-title', label), el('span', 'ref-where'), el('span', 'ref-excerpt'));
  return row;
}

/** "Find it": searches by the row's own words and opens the best match, if there is one. */
function findIt(row, label, ref) {
  const b = el('button', 'ref-find', 'Find it');
  b.type = 'button';
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const hits = await finder?.(label).catch(() => []) || [];
    const hit = hits.find((h) => h.ref !== ref);
    if (!hit) { b.textContent = 'Not found'; b.disabled = true; return; }
    openRef(finderApi, hit.ref, e.metaKey || e.ctrlKey);
  });
  return b;
}

function fill(row, label, ref, seen) {
  row.classList.remove('is-loading');
  row.seen = seen;
  if (seen.access !== 'ok') {
    row.classList.add('is-unresolved');
    row.querySelector('.ref-where').textContent = REASON[seen.access] || 'Unavailable';
    if (seen.access === 'missing' || seen.access === 'elsewhere') row.querySelector('.ref-excerpt').append(findIt(row, label, ref));
    row.querySelector('.ref-glyph').replaceWith(icon(GLYPH[seen.glyph] || 'file', 'ex-icon ref-glyph'));
    return;
  }
  row.querySelector('.ref-glyph').replaceWith(icon(GLYPH[seen.glyph] || 'file', 'ex-icon ref-glyph'));
  row.querySelector('.ref-title').textContent = seen.title || label;
  row.querySelector('.ref-where').textContent = seen.where || '';
  row.querySelector('.ref-excerpt').textContent = seen.excerpt || '';
  row.title = [seen.title, seen.where].filter(Boolean).join(' · ');
}

/** Rows for the lone references in `root`; resolved in batches, filled as the answers arrive. */
export async function decorateRefs(root, api, { rows = true } = {}) {
  if (!api?.refs || !rows) return;
  hoverRefs(api);
  finderApi = api; finder = (q) => api.refs.search(q, { limit: 5 });
  const found = [];
  for (const block of root.querySelectorAll('p, li')) {
    if (block.closest('.ref-row') || block.querySelector(':scope > .ref-row')) continue;
    const one = lone(block);
    if (!one) continue;
    const row = rowOf(one.label, one.embed);
    const open = (e) => { e.preventDefault?.(); openRef(api, one.ref, e.metaKey || e.ctrlKey); };
    row.addEventListener('click', open);
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(e); });
    const nested = [...block.children].filter((n) => n.nodeName === 'UL' || n.nodeName === 'OL');
    block.replaceChildren(row, ...nested);
    found.push({ ...one, row });
  }
  for (let i = 0; i < found.length; i += BATCH) {
    const part = found.slice(i, i + BATCH);
    let seen;
    try { seen = await api.refs.resolve(part.map((f) => f.ref)); } catch { seen = part.map(() => ({ access: 'missing' })); }
    part.forEach((f, n) => fill(f.row, f.label, f.ref, seen[n] || { access: 'missing' }));
  }
}

/** Opens a reference through main and hands the answer to the window's opener. */
export async function openRef(api, ref, beside = false) {
  let target = null;
  try { target = await api.refs.open(ref); } catch { /* shown as no change */ }
  if (target && opener) opener({ ...target, beside });
  return target;
}

/** One listener for every integra:// link on the page (chat, quick notes, reading view). */
export function listenForRefs(api) {
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[data-ref]');
    if (!a) return;
    e.preventDefault();
    openRef(api, a.getAttribute('href'), e.metaKey || e.ctrlKey);
  });
}
