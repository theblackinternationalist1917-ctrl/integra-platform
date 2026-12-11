/* Personal bookmarks share the existing per-vault pinboard and its folder ordering. */
import { centreViews } from './centreViews.js';
import { icon } from './explorerItems.js';

let api, changed = () => {}, notify = () => {}, ready = Promise.resolve();
let state = { own: [], ownName: '', lastGroup: '' }, loaded = false, generation = 0;
const controls = new Set();
const openers = new Map();
export const bookmarkKey = (kind, id) => `integra://bookmark/${kind}/${encodeURIComponent(id)}`;
export const bookmarkBoard = () => state;
const paths = list => list.flatMap(n => n.group ? paths(n.items) : [n.path]);
export const hasBookmark = path => paths(state.own).includes(path);
export const registerBookmarkOpener = (kind, open) => openers.set(kind, open);

function paint() {
  for (const weak of controls) {
    const button = weak.deref();
    if (button) button.refreshBookmark(); else controls.delete(weak);
  }
  changed(state);
}
export function initializeBookmarks(client, onChange, onError) {
  api = client; changed = onChange; notify = onError;
  window.addEventListener('integra:vault-opened', () => refreshBookmarks({ reset: true }));
  return refreshBookmarks({ reset: true });
}
export function refreshBookmarks({ reset = false } = {}) {
  const ticket = ++generation;
  if (reset) { loaded = false; state = { own: [], ownName: '', lastGroup: '' }; paint(); }
  ready = api.pins.bookmarks().then(next => {
    if (ticket !== generation) return;
    state = next; loaded = true; paint();
  }).catch(error => { if (ticket === generation) notify(error.message); });
  return ready;
}
export async function editBookmark(op) {
  const ticket = generation;
  await ready;
  if (ticket !== generation) throw new Error('Bookmarks changed. Try again.');
  if (!loaded) throw new Error('Bookmarks are not available yet');
  const vaultRoot = state.vaultRoot;
  const next = await api.pins.edit({ ...op, vaultRoot });
  if (ticket === generation) { state = { ...next, vaultRoot }; paint(); }
  return next.made;
}
export const setBookmark = (path, on, title = '', into = 'recent') => editBookmark({ op: 'pin', path, on, title, into });
export async function openBookmark(path, tree) {
  try {
    if (/^https?:\/\//i.test(path)) { await centreViews.open('browser'); await api.browser.go(path); return; }
    const match = /^integra:\/\/bookmark\/([^/]+)\/(.+)$/.exec(path);
    if (match) {
      const open = openers.get(match[1]);
      if (!open) throw new Error('That view is not available');
      await open(decodeURIComponent(match[2])); return;
    }
    if (/\.atlas$/i.test(path)) { await tree.onOpenAtlas?.(path); return; }
    if (path.endsWith('/')) { tree.reveal(path.slice(0, -1)); return; }
    if (/\.(md|markdown|txt)$/i.test(path)) await tree.onOpen(path);
    else await tree.onOpenFile(path);
  } catch (error) { notify(error.message); }
}

/** Notes keep the seal; other views use a conventional pin. Targets are read on refresh. */
export function bookmarkButton(item, { note = false, onError = error => notify(error.message) } = {}) {
  const button = document.createElement('button');
  button.type = 'button'; button.className = note ? 'bookmark-seal bookmark-note-seal' : 'bookmark-seal';
  if (note) {
    const seal = document.createElement('span'); seal.className = 'logo'; seal.setAttribute('aria-hidden', 'true');
    button.append(seal);
  } else button.append(icon('pin', 'bookmark-pin'));
  button.refreshBookmark = () => {
    const target = item();
    const on = target && hasBookmark(target.path);
    button.disabled = !loaded || !target;
    button.classList.toggle('is-pinned', Boolean(on));
    button.setAttribute('aria-pressed', String(Boolean(on)));
    button.title = on ? 'Remove from bookmarks' : 'Add to bookmarks';
    button.setAttribute('aria-label', button.title);
  };
  button.addEventListener('click', event => {
    event.preventDefault(); event.stopPropagation();
    const target = item();
    if (target) setBookmark(target.path, !hasBookmark(target.path), target.title || '').catch(onError);
  });
  controls.add(new WeakRef(button)); button.refreshBookmark();
  return button;
}
