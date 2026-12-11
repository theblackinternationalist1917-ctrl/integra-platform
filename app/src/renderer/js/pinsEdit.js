/*
 * Arrange bookmarks in the tree: rename, nest, move and reorder their folders and entries.
 * Dropping onto a folder puts an item inside; its top edge inserts before it. The heading
 * accepts drops at the top level. Names are optional and edited in place.
 */
import { plainError as plain } from './dom.js';

const PIN = 'application/x-integra-pin';

/** `own`'s groups, as `{id, label, inside}`: label "Work › Q3"; `inside` every group it holds. */
function groupsOf(own) {
  const out = [];
  const walk = (list, trail) => {
    for (const n of list) {
      if (!n.group) continue;
      const entry = { id: n.group, label: [...trail, n.name || 'Folder'].join(' › '), inside: new Set() };
      out.push(entry);
      const before = out.length;
      walk(n.items, [...trail, n.name || 'Folder']);
      for (const sub of out.slice(before)) entry.inside.add(sub.id);
    }
  };
  walk(own, []);
  return out;
}

/** The group holding `ref` (`{path}` or `{group}`), or null at the top. */
function parentOf(own, ref) {
  const walk = (list, parent) => {
    for (const n of list) {
      if (ref.group ? n.group === ref.group : !n.group && n.path === ref.path) return parent;
      if (n.group) { const found = walk(n.items, n.group); if (found !== undefined) return found; }
    }
    return undefined;
  };
  return walk(own, null) ?? null;
}

export function pinsEdit({ tree, board, edit, setStatus, menu }) {
  const findGroup = (list, id) => { for (const n of list) { if (n.group === id) return n; if (n.group) { const hit = findGroup(n.items, id); if (hit) return hit; } } };
  const rowFor = (ref) => tree.root.querySelector(ref.group ? `.row[data-group="${CSS.escape(ref.group)}"]`
    : `.row[data-pinned="true"]:not([data-general])[data-path="${CSS.escape(ref.path)}"]`);

  /**
   * Turns `label` (a row's name, or General Pins' heading) into a field holding `value`; Enter or
   * leaving it calls `commit` with the new text, Escape leaves it as it was.
   */
  function nameIn(label, value, commit) {
    if (!label) return;
    const input = document.createElement('input');
    input.className = 'tree-rename';
    input.value = value;
    input.spellcheck = false;
    input.maxLength = 120;
    const shown = [...label.childNodes];
    label.replaceChildren(input);
    input.focus();
    input.select();
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      const text = input.value;
      label.replaceChildren(...shown);
      if (save && text.trim() !== value.trim()) await commit(text.trim()).catch((e) => setStatus(plain(e)));
      tree.render();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('click', (e) => e.stopPropagation());
  }

  const renamePin = (path) => {
    const row = rowFor({ path });
    nameIn(row?.querySelector('.name'), row?.querySelector('.name').textContent || '', (title) => edit({ op: 'title', path, title }));
  };
  const renameGroup = (group) => {
    const row = rowFor({ group });
    nameIn(row?.querySelector('.name'), (findGroup(board().own, group)?.name || ''), (name) => edit({ op: 'renameGroup', group, name }));
  };
  /** A new group, named at once in its row. */
  async function newGroup(at) {
    const made = await edit({ op: 'newGroup', name: '', ...at });
    if (made) renameGroup(made);
  }

  /** "Move to folder…": every group it can go into, then a new one, then the top when it is in one. */
  function moveMenu(ref, x, y) {
    const own = board().own, from = parentOf(own, ref);
    const choices = groupsOf(own).filter((g) => g.id !== from && g.id !== ref.group && !(ref.group && groupsOf(own).find((x) => x.id === ref.group)?.inside.has(g.id)));
    menu(x, y, [
      ...choices.map((g) => ({ label: g.label, run: () => edit({ op: 'move', ...ref, into: g.id }) })),
      ...(choices.length ? ['-'] : []),
      { label: 'New folder…', run: () => (ref.path ? newGroup({ path: ref.path }) : edit({ op: 'newGroup', name: '' }).then(async made => { if (made) { await edit({ op: 'move', ...ref, into: made }); renameGroup(made); } })) },
      ...(from ? [{ label: 'Out of the folder', run: () => edit({ op: 'move', ...ref }) }] : []),
    ]);
  }

  // --- dragging ------------------------------------------------------------------------------------

  const own = (row) => row && row.dataset.pinned === 'true' && !row.dataset.general && tree.root.contains(row) ? row : null;
  let marked = null;
  const unmark = () => { marked?.classList.remove('is-drop-target'); marked = null; };
  tree.root.addEventListener('dragstart', (event) => {
    const row = own(event.target.closest?.('.row'));
    if (!row) return;
    event.dataTransfer.setData(PIN, JSON.stringify(row.dataset.group ? { group: row.dataset.group } : { path: row.dataset.path }));
    event.dataTransfer.effectAllowed = row.dataset.group ? 'move' : 'all';
  });
  const over = (event) => {
    if (![...event.dataTransfer.types].includes(PIN)) return;
    const row = own(event.target.closest?.('.row')) || event.target.closest?.('.pin-head');
    if (!row) return; // not over one's own pins: a file's drag, as ever
    event.preventDefault(); event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    const before = row.dataset.group && event.clientY < row.getBoundingClientRect().top + row.getBoundingClientRect().height * .3;
    row.dataset.bookmarkDrop = before ? 'before' : 'inside';
    if (marked !== row) { unmark(); marked = row; row.classList.add('is-drop-target'); }
  };
  tree.root.addEventListener('dragenter', over, true);
  tree.root.addEventListener('dragover', over, true);
  tree.root.addEventListener('dragleave', (event) => { if (!tree.root.contains(event.relatedTarget)) unmark(); });
  document.addEventListener('dragend', unmark);
  tree.root.addEventListener('drop', (event) => {
    if (![...event.dataTransfer.types].includes(PIN)) return;
    const row = own(event.target.closest?.('.row')) || event.target.closest?.('.pin-head');
    if (!row) return;
    event.preventDefault(); event.stopPropagation();
    unmark();
    let ref;
    try { ref = JSON.parse(event.dataTransfer.getData(PIN)); } catch { return; }
    if (row.classList.contains('pin-head')) edit({ op: 'move', ...ref });
    else if (row.dataset.group && row.dataset.bookmarkDrop === 'before') edit({ op: 'move', ...ref, before: { group: row.dataset.group } });
    else if (row.dataset.group) edit({ op: 'move', ...ref, into: row.dataset.group });
    else edit({ op: 'move', ...ref, before: { path: row.dataset.path } });
  }, true);

  // --- the menus -----------------------------------------------------------------------------------

  /** The status bar pin's menu: the top and every group, ticked where the note is; choosing one puts it there. */
  function placeMenu(path, pinned, x, y) {
    const b = board(), where = pinned ? parentOf(b.own, { path }) : undefined;
    const places = [{ id: null, label: b.ownName || 'Bookmarks' }, ...groupsOf(b.own).map((g) => ({ id: g.id, label: `${b.ownName || 'Bookmarks'} › ${g.label}` }))];
    menu(x, y, [
      ...places.map((place) => ({
        label: place.label,
        checked: pinned && where === place.id,
        run: () => (!pinned ? edit({ op: 'pin', path, on: true, into: place.id })
          : where !== place.id ? edit({ op: 'move', path, into: place.id }) : null),
      })),
      '-',
      { label: 'New folder…', run: async () => { if (!pinned) await edit({ op: 'pin', path, on: true, into: null }); await newGroup({ path }); } },
      ...(pinned ? [{ label: 'Remove bookmark', run: () => edit({ op: 'pin', path, on: false }) }] : []),
    ]);
  }

  return {
    placeMenu, newGroup,
    /** Items for one's own pinned note, in the pinned section. */
    pinItems: (path, x, y) => [
      { label: 'Rename bookmark…', run: () => renamePin(path) },
      { label: 'Move to folder…', run: () => moveMenu({ path }, x, y) },
    ],
    /** The menu for a group of one's own pins. */
    groupMenu: (group, x, y) => menu(x, y, [
      { label: 'Rename…', run: () => renameGroup(group) },
      { label: 'New folder inside', run: () => newGroup({ group }) },
      { label: 'Move to folder…', run: () => moveMenu({ group }, x, y) },
      '-',
      { label: 'Remove folder (keeps bookmarks)', run: () => edit({ op: 'ungroup', group }) },
    ]),
    headMenu: (head, _general, x, y) => menu(x, y, [
      { label: 'New folder…', run: () => newGroup({}) },
    ]),
  };
}
