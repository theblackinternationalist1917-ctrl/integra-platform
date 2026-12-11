/*
 * The open file's name, in the middle of the note bar, renamed where it is shown: click it, type,
 * Enter (or click away) to rename, Esc to leave it. Works for every file the centre pane opens —
 * notes, Word documents, spreadsheets, PDFs — keeping the extension, and links to it follow
 * (renameWithLinks). The open file follows its new name through vault.rename (followMoves.js).
 */

import { renameWithLinks } from './inlineTitle.js';
import { plainError as plain } from './dom.js';

const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

export function crumbRename({ el, api, tree, refresh, setStatus, afterRename }) {
  el.tabIndex = 0;
  el.title = 'Rename';
  el.setAttribute('role', 'button');
  el.addEventListener('click', start);
  // The path's slashes drawn with room around them; the text (and so `textContent`) is unchanged.
  new MutationObserver(() => {
    const only = el.childNodes.length === 1 && el.firstChild.nodeType === 3 ? el.firstChild.data : null;
    if (!only || !only.includes('/')) return;
    el.replaceChildren(...only.split('/').flatMap((part, i) => {
      const sep = document.createElement('span');
      sep.className = 'crumb-sep';
      sep.textContent = '/';
      return i ? [sep, document.createTextNode(part)] : [document.createTextNode(part)];
    }));
  }).observe(el, { childList: true });
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); start(); } });

  function start() {
    const path = el.textContent;
    if (!path || el.querySelector('input')) return;
    const file = path.split('/').pop();
    const dot = file.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [file.slice(0, dot), file.slice(dot)] : [file, ''];
    const input = document.createElement('input');
    input.className = 'crumb-rename';
    input.value = stem;
    input.spellcheck = false;
    input.setAttribute('aria-label', 'File name');
    input.size = Math.max(8, stem.length + 2);
    el.replaceChildren(input);
    el.classList.add('is-renaming');
    input.focus();
    input.select();
    let done = false;
    const finish = async (keep) => {
      if (done) return;
      done = true;
      el.classList.remove('is-renaming');
      const name = input.value.trim().replace(/[\\/:]/g, '-').replace(/^\.+/, '');
      el.textContent = path;
      if (!keep || !name || name === stem) return;
      const dir = dirOf(path);
      const to = (dir ? `${dir}/` : '') + name + ext;
      try {
        await renameWithLinks(api, path, to);
        await refresh();
        el.textContent = to;
        tree.setActive(to);
        afterRename?.(to);
      } catch (error) { setStatus(`Couldn't rename: ${plain(error)}`); }
    };
    input.addEventListener('input', () => { input.size = Math.max(8, input.value.length + 2); });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
  }
}
