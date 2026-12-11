/* One Bookmarks section; the Integra seal under a note is its bookmark control. */
import { menu } from './contextMenu.js';
import { pinsEdit } from './pinsEdit.js';
import { bookmarkBoard, initializeBookmarks, refreshBookmarks, editBookmark, hasBookmark, setBookmark, openBookmark } from './bookmarks.js';
import { plainError } from './dom.js';

export function pinsView({ tree, api, editor, mark, setStatus = () => {} }) {
  const fail = error => setStatus(plainError(error));
  const draw = () => {
    tree.setPinned(bookmarkBoard());
    if (!mark) return;
    const on = Boolean(editor.path && hasBookmark(editor.path));
    mark.disabled = !editor.path;
    mark.classList.toggle('is-pinned', on);
    mark.setAttribute('aria-pressed', String(on));
    mark.title = on ? 'Remove from bookmarks (right-click to choose a folder)' : 'Add to bookmarks (right-click to choose a folder)';
    mark.setAttribute('aria-label', mark.title);
  };
  const edit = op => editBookmark(op).catch(error => { fail(error); return null; });
  const set = (path, on) => setBookmark(path, on, '', null).catch(fail);
  const arrange = pinsEdit({ tree, board: bookmarkBoard, edit, setStatus, menu });
  mark?.addEventListener('click', () => { if (editor.path) setBookmark(editor.path, !hasBookmark(editor.path)).catch(fail); });
  mark?.addEventListener('contextmenu', event => {
    event.preventDefault();
    if (editor.path) arrange.placeMenu(editor.path, hasBookmark(editor.path), event.clientX, event.clientY);
  });
  tree.onPinGroup = (group, open) => edit({ op: 'open', group, open });
  tree.onBookmark = path => openBookmark(path, tree);
  const setNodes = tree.setNodes.bind(tree);
  tree.setNodes = nodes => { setNodes(nodes); refreshBookmarks(); };
  const setActive = tree.setActive.bind(tree);
  tree.setActive = path => { setActive(path); draw(); };
  tree.pins = { has: hasBookmark, set, arrange };
  api.pins.onChanged?.(refreshBookmarks);
  initializeBookmarks(api, draw, fail);
  return { load: refreshBookmarks, set, has: hasBookmark };
}
