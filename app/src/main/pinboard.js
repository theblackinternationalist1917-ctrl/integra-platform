'use strict';
/*
 * A vault's pinboard, as kept in Integra's own state (pins.js): this person's own pins — named as
 * they like, in groups they make and nest — and, for a local vault, its General Pins and their name.
 *
 *   ownName      ''           what one's own pins are headed here; '' for "Pinned"
 *   lastGroup    ''           the group a pin was last put in ('' for the top): the status bar's pin uses it
 *   own          [node, …]   top first, where a node is
 *                  { path, title }                 a pinned note; `title` '' shows the note's own name
 *                  { group, name, open, items }    a group of nodes, folded when `open` is false
 *   general      ["path", …]  a local vault's General Pins, top first (a shared vault's are its own)
 *   generalName  ''           what General Pins is called here; '' for "General Pins"
 *
 * Everything here may have been edited on disk, so it is rebuilt field by field when read, and
 * every change goes through `edit`, which refuses anything that would not read back the same.
 */
const crypto = require('node:crypto');

const MAX_PINS = 500;
const MAX_GROUPS = 100;
const MAX_DEPTH = 6;
const NAME = 60;
const TITLE = 120;
const GROUP_ID = /^[0-9a-f]{12}$/;

const cleanPath = (p) => typeof p === 'string' && p && p.length <= 1024 && !p.startsWith('/') && !p.split('/').includes('..') ? p : '';
const cleanTarget = (value) => {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u001f\u007f]/.test(value)) return '';
  if (/^https?:\/\//i.test(value)) {
    try { const url = new URL(value); return url.hostname && !url.username && !url.password ? url.href : ''; } catch { return ''; }
  }
  if (value.startsWith('integra://bookmark/')) {
    const match = /^integra:\/\/bookmark\/(board|course|shared-course|quicknote|news)\/([^/?#]+)$/.exec(value);
    if (!match) return '';
    try { const id = decodeURIComponent(match[2]); return id && id.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(id) ? value : ''; } catch { return ''; }
  }
  return /^[a-z][a-z0-9+.-]*:/i.test(value) ? '' : cleanPath(value);
};
const cleanText = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** A board from whatever the state holds — or from the flat lists kept before groups existed. */
function readBoard(raw, { legacyOwn = [], legacyGeneral = [] } = {}) {
  const seen = new Set(), ids = new Set();
  let pins = 0, groups = 0;
  const nodes = (list, depth) => {
    const out = [];
    for (const item of Array.isArray(list) ? list : []) {
      if (item && typeof item === 'object' && GROUP_ID.test(item.group) && depth < MAX_DEPTH && groups < MAX_GROUPS) {
        groups += 1;
        ids.add(item.group);
        out.push({ group: item.group, name: cleanText(item.name, NAME), open: item.open !== false, items: nodes(item.items, depth + 1) });
      } else {
        const path = cleanTarget(item?.path);
        if (!path || seen.has(path) || pins >= MAX_PINS) continue;
        seen.add(path); pins += 1;
        out.push({ path, title: cleanText(item.title, TITLE) });
      }
    }
    return out;
  };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const own = nodes(raw.own, 0);
    return {
      ownName: cleanText(raw.ownName, NAME),
      lastGroup: ids.has(raw.lastGroup) ? raw.lastGroup : '',
      own,
      general: [...new Set((Array.isArray(raw.general) ? raw.general : []).map(cleanPath).filter(Boolean))].slice(0, MAX_PINS),
      generalName: cleanText(raw.generalName, NAME),
      ...(raw.bookmarks === true ? { bookmarks: true } : {}),
    };
  }
  // Before groups: most recently pinned last.
  return {
    ownName: '',
    lastGroup: '',
    own: nodes([...legacyOwn].reverse().map((path) => ({ path })), 0),
    general: [...new Set([...legacyGeneral].reverse().map(cleanPath).filter(Boolean))].slice(0, MAX_PINS),
    generalName: '',
  };
}

/** Every pinned path in `own`, top first. */
function ownPaths(own) {
  const out = [];
  const walk = (list) => list.forEach((n) => (n.group ? walk(n.items) : out.push(n.path)));
  walk(own);
  return out;
}

/** `[container, index]` of the node for `ref` (`{path}` or `{group}`), or null. */
function locate(own, ref) {
  const find = (list) => {
    for (let i = 0; i < list.length; i += 1) {
      const n = list[i];
      if (ref.group ? n.group === ref.group : !n.group && n.path === ref.path) return [list, i];
      if (n.group) { const found = find(n.items); if (found) return found; }
    }
    return null;
  };
  return find(own);
}

const depthOf = (own, group) => {
  const walk = (list, depth) => {
    for (const n of list) {
      if (!n.group) continue;
      if (n.group === group) return depth;
      const d = walk(n.items, depth + 1);
      if (d >= 0) return d;
    }
    return -1;
  };
  return walk(own, 0);
};
const height = (node) => (node.group ? 1 + Math.max(0, ...node.items.map(height)) : 0);
const contains = (node, group) => Boolean(node.group && (node.group === group || node.items.some((n) => contains(n, group))));
const groupCount = (own) => { let n = 0; const walk = (l) => l.forEach((x) => { if (x.group) { n += 1; walk(x.items); } }); walk(own); return n; };
const refOf = (op) => (op.group ? { group: String(op.group) } : { path: cleanTarget(op.path) });

/**
 * One change to a board, returned as a new board (and, for a new group, its id). Throws, with
 * words a person can read, for anything that cannot be done.
 */
function edit(board, op) {
  const next = structuredClone(board);
  const own = next.own;
  const need = (ref) => {
    const at = (ref.path || ref.group) && locate(own, ref);
    if (!at) throw new Error(ref.group ? 'That group is gone' : 'That note is not pinned');
    return at;
  };
  switch (op?.op) {
    case 'pin': { // { path, on, into?: group | null (the top) | 'recent' (where a pin last went) }
      const path = cleanTarget(op.path);
      if (!path) throw new Error('Choose a note');
      const at = locate(own, { path });
      if (op.on === true) {
        if (at) return { board };
        if (ownPaths(own).length >= MAX_PINS) throw new Error(`At most ${MAX_PINS} notes can be pinned`);
        const into = op.into === 'recent' ? next.lastGroup : op.into ? String(op.into) : '';
        const group = into && locate(own, { group: into });
        if (into && !group) throw new Error('That group is gone');
        if (group) { group[0][group[1]].open = true; group[0][group[1]].items.unshift({ path, title: cleanText(op.title, TITLE) }); } else own.unshift({ path, title: cleanText(op.title, TITLE) });
        next.lastGroup = group ? into : '';
      } else if (at) at[0].splice(at[1], 1);
      return { board: next };
    }
    case 'title': { // { path, title }
      const [list, i] = need({ path: cleanTarget(op.path) });
      list[i].title = cleanText(op.title, TITLE);
      return { board: next };
    }
    case 'newGroup': { // { name, path? (put this pin in it, where it was), group? (inside this group) }
      if (groupCount(own) >= MAX_GROUPS) throw new Error(`At most ${MAX_GROUPS} groups`);
      const made = { group: crypto.randomBytes(6).toString('hex'), name: cleanText(op.name, NAME), open: true, items: [] };
      if (op.path) {
        const [list, i] = need({ path: cleanTarget(op.path) });
        if (list !== own && depthOf(own, parentGroup(own, list)) + 1 > MAX_DEPTH - 1) throw new Error('Groups can be nested at most six deep');
        made.items.push(list[i]);
        list.splice(i, 1, made);
      } else if (op.group) {
        const [list, i] = need({ group: String(op.group) });
        if (depthOf(own, op.group) + 1 > MAX_DEPTH - 1) throw new Error('Groups can be nested at most six deep');
        list[i].open = true;
        list[i].items.unshift(made);
      } else own.unshift(made);
      if (op.path) next.lastGroup = made.group;
      return { board: next, made: made.group };
    }
    case 'renameGroup': { // { group, name }
      const [list, i] = need({ group: String(op.group) });
      list[i].name = cleanText(op.name, NAME);
      return { board: next };
    }
    case 'open': { // { group, open }
      const [list, i] = need({ group: String(op.group) });
      list[i].open = op.open !== false;
      return { board: next };
    }
    case 'ungroup': { // { group }: its pins and groups take its place
      const [list, i] = need({ group: String(op.group) });
      list.splice(i, 1, ...list[i].items);
      if (next.lastGroup === op.group) next.lastGroup = '';
      return { board: next };
    }
    case 'move': { // { path | group, into?: group, before?: {path} | {group} }: to the top of `into`, or just above `before`
      const ref = refOf(op);
      const [from, i] = need(ref);
      const node = from[i];
      let target, index;
      if (op.before) {
        const beforeRef = refOf(op.before);
        if (beforeRef.group === ref.group && beforeRef.path === ref.path) return { board };
        [target] = need(beforeRef);
        if (node.group && target !== own && contains(node, parentGroup(own, target))) throw new Error('A group cannot go inside itself');
        from.splice(i, 1);
        index = need(beforeRef)[1];
      } else {
        if (op.into) {
          const into = String(op.into);
          if (contains(node, into)) throw new Error('A group cannot go inside itself');
          const [list, j] = need({ group: into });
          target = list[j].items; list[j].open = true;
        } else target = own;
        from.splice(i, 1);
        index = 0;
      }
      const parent = target === own ? null : parentGroup(own, target);
      if ((parent ? depthOf(own, parent) + 1 : 0) + height(node) > MAX_DEPTH) throw new Error('Groups can be nested at most six deep');
      target.splice(index, 0, node);
      if (!node.group && !op.before) next.lastGroup = parent || '';
      return { board: next };
    }
    case 'ownName': // { name }
      next.ownName = cleanText(op.name, NAME);
      return { board: next };
    case 'generalName': // { name } — a local vault's
      next.generalName = cleanText(op.name, NAME);
      return { board: next };
    default:
      throw new Error('Unknown pin change');
  }
}

/** The id of the group whose items are `list`. */
function parentGroup(own, list) {
  let found = null;
  const walk = (l) => l.forEach((n) => { if (n.group) { if (n.items === list) found = n.group; else walk(n.items); } });
  walk(own);
  return found;
}

/** A note or folder renamed or moved: pins of it and under it follow. */
function follow(board, from, to) {
  const map = (p) => {
    if (p.startsWith('integra://bookmark/news/')) return 'integra://bookmark/news/' + encodeURIComponent(map(decodeURIComponent(p.slice('integra://bookmark/news/'.length))));
    if (/^[a-z][a-z0-9+.-]*:/i.test(p)) return p;
    return p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p;
  };
  const walk = (list) => list.map((n) => (n.group ? { ...n, items: walk(n.items) } : { ...n, path: map(n.path) }));
  return { ...board, own: walk(board.own), general: board.general.map(map) };
}

/** Gone to the Trash: pins of it and under it go too (groups stay, if emptied). */
function drop(board, relPath) {
  const gone = (p) => {
    if (p.startsWith('integra://bookmark/news/')) p = decodeURIComponent(p.slice('integra://bookmark/news/'.length));
    else if (/^[a-z][a-z0-9+.-]*:/i.test(p)) return false;
    return p === relPath || p.startsWith(`${relPath}/`);
  };
  const walk = (list) => list.filter((n) => n.group || !gone(n.path)).map((n) => (n.group ? { ...n, items: walk(n.items) } : n));
  return { ...board, own: walk(board.own), general: board.general.filter((p) => !gone(p)) };
}

module.exports = { readBoard, ownPaths, edit, follow, drop, MAX_PINS, MAX_DEPTH, NAME, TITLE, cleanTarget };
