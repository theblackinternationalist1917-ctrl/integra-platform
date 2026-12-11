/*
 * The list of sets (plan 01 §5.7), where the crumb slides to, following the group-chat pattern: All sets, then each
 * set with its unread count and, under it, its sources; then `+ New set`. A set is a note, so its name is the note's
 * title; choosing one slides back to its river. A source that last failed carries a grey dot, and says when it last
 * worked; right-click it for its menu (newsMenus.sourceMenu).
 */
import { el } from './explorerItems.js';
import { ago } from './newsRiver.js';

/** A one-field prompt anchored to `host`, resolving to the trimmed text or '' when cancelled. */
export function ask(host, title, value = '') {
  return new Promise((resolve) => {
    const form = el('form', 'news-ask');
    const label = el('label', null, title);
    const input = el('input');
    input.value = value;
    input.maxLength = 80;
    label.append(input);
    form.append(label);
    host.append(form);
    let done = false;
    const finish = (v) => { if (done) return; done = true; form.remove(); resolve(v.trim()); };
    form.addEventListener('submit', (e) => { e.preventDefault(); finish(input.value); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(''); } });
    input.addEventListener('blur', () => finish(input.value));
    input.focus();
    input.select();
  });
}

/** One source under its set: its name, and a grey dot when its last check failed. */
function sourceRow(source, set, onSourceMenu) {
  const row = el('div', `news-source-row${source.muted ? ' is-muted' : ''}`);
  row.dataset.url = source.url;
  const failed = Boolean(source.lastError);
  row.append(el('span', `news-source-dot${failed ? ' is-failing' : ''}`), el('span', 'news-source-name', source.title || source.url));
  const checked = source.lastSuccess ? `Last checked ${ago(source.lastSuccess)}` : 'Not checked yet';
  row.title = [source.feed || source.url, failed ? `${checked} · ${source.lastError}` : checked, source.muted ? 'Muted' : ''].filter(Boolean).join('\n');
  row.addEventListener('contextmenu', (e) => { e.preventDefault(); onSourceMenu(e, source, set); });
  return row;
}

/** Fill `host` with the sets. `unread` maps 'all' and each set path to its unread count; `sources` each path to its sources. */
export function renderSets(host, { sets, unread, sources = {}, active, onOpen, onNew, onSetMenu, onSourceMenu }) {
  const row = (label, path, count, set = null) => {
    const b = el('button', `news-set${active === path ? ' is-on' : ''}`); b.type = 'button'; b.dataset.path = path;
    b.append(el('span', 'news-set-name', label), el('span', 'news-set-count', count ? String(count) : ''));
    b.addEventListener('click', () => onOpen(path));
    if (set) b.addEventListener('contextmenu', (e) => { e.preventDefault(); onSetMenu(e, set); });
    return b;
  };
  const group = (set) => {
    const box = el('div', 'news-set-group');
    box.append(row(set.title, set.path, unread[set.path], set));
    const list = sources[set.path] || [];
    if (list.length) { const under = el('div', 'news-source-list'); under.append(...list.map((s) => sourceRow(s, set, onSourceMenu))); box.append(under); }
    return box;
  };
  const make = el('button', 'news-set is-new', '+ New set'); make.type = 'button';
  make.addEventListener('click', onNew);
  const list = el('div', 'news-set-list');
  list.append(...(sets.length ? [row('All sets', 'all', unread.all)] : []), ...sets.map(group), make);
  host.replaceChildren(list);
}
