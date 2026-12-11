/*
 * Search notes: the text of every note in the vault, from the Files header (or ⇧⌘F). The file
 * list gives way to a search box and results — each note's title, its folder, and the passage
 * that matched with the words picked out. Enter or a click opens the note at that line; Escape,
 * or the button again, brings the file list back. The index is the one the assistant searches
 * (vaultIndex.js), so nothing is read from disk here.
 */

import { el } from './explorerItems.js';

/** The query's words to pick out in results. Letters of any script count: `\W` alone would
 *  cut "Über" to "ber" and drop Chinese and Japanese entirely. */
export const words = (q) => [...new Set(q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => [...w].length > 1 || /[^\x00-\x7f]/.test(w)))];
/** A passage as prose: markdown's marks (#, **, `, [[ ]], list dashes) are noise in a result. */
export const plain = (text) => text
  .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/gm, '')
  .replace(/\*\*|__|~~|==|`|\[\[|\]\]/g, '')
  .replace(/(^|\s)[*_](?=\S)|(?<=\S)[*_](?=\s|[.,;:!?)]|$)/g, '$1')
  .replace(/\s+/g, ' ').trim();
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Text with the query's words wrapped in <mark>, built as nodes. */
function marked(text, terms) {
  const box = el('span', 'vs-excerpt');
  if (!terms.length) { box.textContent = text; return box; }
  const re = new RegExp(`(${terms.map(escape).join('|')})`, 'giu');
  for (const part of text.split(re)) {
    if (!part) continue;
    box.appendChild(re.test(part) ? el('mark', null, part) : document.createTextNode(part));
    re.lastIndex = 0;
  }
  return box;
}

export function vaultSearch({ panel, button, api, tree, editor, keymap }) {
  const box = el('section', 'vsearch');
  box.hidden = true;
  const input = el('input', 'vs-input');
  input.type = 'search';
  input.placeholder = 'Search notes…';
  input.setAttribute('aria-label', 'Search the text of every note');
  const status = el('div', 'vs-status');
  const list = el('ul', 'vs-results');
  box.append(input, status, list);
  panel.querySelector('.panel-head').after(box);
  let open = false;
  let release = null;
  let timer = null;
  let hits = [];
  let at = -1;

  async function run() {
    const q = input.value.trim();
    if (!q) { list.replaceChildren(); status.textContent = ''; hits = []; return; }
    const found = await api.vault.search(q, 40).catch(() => []);
    if (q !== input.value.trim()) return;
    hits = found;
    at = hits.length ? 0 : -1;
    const terms = words(q);
    status.textContent = hits.length ? `${hits.length}${hits.length === 40 ? '+' : ''} note${hits.length === 1 ? '' : 's'}` : 'No notes match';
    list.replaceChildren(...hits.map((hit, i) => {
      const li = el('li', `vs-hit${i === at ? ' is-at' : ''}`);
      const folder = hit.path.split('/').slice(0, -1).join(' › ');
      li.append(el('span', 'vs-title', hit.title), ...(folder ? [el('span', 'vs-folder', folder)] : []), marked(plain(hit.text), terms));
      li.addEventListener('click', () => go(i));
      return li;
    }));
  }

  async function go(i) {
    const hit = hits[i];
    if (!hit) return;
    await tree.onOpen(hit.path);
    const terms = words(input.value);
    const line = editor.value.split('\n').findIndex((l) => terms.some((t) => l.toLowerCase().includes(t)));
    if (line >= 0) editor.gotoLine(line + 1);
  }

  function move(by) {
    if (!hits.length) return;
    at = (at + by + hits.length) % hits.length;
    [...list.children].forEach((li, i) => li.classList.toggle('is-at', i === at));
    list.children[at]?.scrollIntoView({ block: 'nearest' });
  }

  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 150); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); go(at); }
  });

  function show() {
    panel.dataset.open = 'true';
    if (!open) {
      open = true;
      box.hidden = false;
      panel.classList.add('is-searching');
      button.classList.add('is-on');
      button.setAttribute('aria-pressed', 'true');
      release = keymap.pushEscape(hide);
    }
    input.focus();
    input.select();
  }
  function hide() {
    if (!open) return;
    open = false;
    box.hidden = true;
    panel.classList.remove('is-searching');
    button.classList.remove('is-on');
    button.setAttribute('aria-pressed', 'false');
    release?.(); release = null;
  }
  button.addEventListener('click', () => (open ? hide() : show()));
  return { show, hide, toggle: () => (open ? hide() : show()) };
}
