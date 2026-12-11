'use strict';
/** Retain old link targets on the physical tree, without modifying signed note text.
 * Only file identities supply aliases; folder migrations are not link targets.
 */
function annotateTree(nodes, docs) {
  const aliases = new Map();
  for (const [id, rel] of docs.layout()) {
    const entry = docs.entry(id), original = entry?.originalPath || entry?.path;
    if (original && original !== rel) aliases.set(rel, original);
  }
  const walk = list => list.map(node => node.kind === 'dir'
    ? { ...node, children: walk(node.children || []) }
    : aliases.has(node.path) ? { ...node, originalPath: aliases.get(node.path) } : node);
  return walk(nodes);
}
/** Exact identities only: never use title or folded lookup for raw media URLs. */
function resolveAlias(rel, docs, context = {}) {
  const layout = docs.layout();
  // A relative Markdown URL is still relative to the source's original folder
  // when migration moved both files. Use identities to recover that coordinate.
  if (typeof context.from === 'string' && typeof context.link === 'string') {
    const source = [...layout].find(([, target]) => target === context.from);
    const entry = source && docs.entry(source[0]), original = entry?.originalPath || entry?.path;
    if (original && !/^[a-z][a-z0-9+.-]*:/i.test(context.link)) {
      const path = require('node:path').posix;
      let link = context.link;
      try { link = decodeURIComponent(link); } catch { /* literal percent */ }
      const old = path.normalize(path.join(path.dirname(original), link));
      if (old !== '..' && !old.startsWith('../') && !path.isAbsolute(old)) rel = old;
    }
  }
  if ([...layout.values()].includes(rel)) return rel;
  const matches = [];
  for (const [id, target] of layout) {
    const entry = docs.entry(id);
    if ((entry?.originalPath || entry?.path) === rel) matches.push(target);
  }
  if (matches.length > 1) throw new Error('Ambiguous migrated media path');
  return matches[0] || rel;
}
/** Match incoming wikilinks to physical identities; ambiguous aliases stay unresolved. */
function noteResolver(docs) {
  const aliases = new Map();
  for (const [id, rel] of docs.layout()) {
    const entry = docs.entry(id), original = entry?.originalPath || entry?.path;
    if (entry?.kind === 'text' && original !== rel) aliases.set(rel, original);
  }
  const bare = value => value.replace(/\.md$/i, '');
  const title = value => bare(value.split('/').pop()).toLowerCase();
  let previous, maps;
  return (target, listed) => {
    if (previous !== listed) {
      previous = listed; maps = Array.from({ length: 6 }, () => new Map());
      const add = (at, key, rel) => {
        const hits = maps[at].get(key) || []; hits.push(rel); maps[at].set(key, hits);
      };
      for (const rel of listed) {
        add(0, bare(rel), rel); add(2, bare(rel).toLowerCase(), rel); add(5, title(rel), rel);
        const old = aliases.get(rel);
        if (old) { add(1, bare(old), rel); add(3, bare(old).toLowerCase(), rel); add(4, title(old), rel); }
      }
    }
    const name = bare(target), keys = [name, name, name.toLowerCase(), name.toLowerCase(), title(target), title(target)];
    for (let at = 0; at < maps.length; at++) {
      const hits = maps[at].get(keys[at]);
      if (hits?.length) return hits.length === 1 ? hits[0] : null;
    }
    return null;
  };
}
module.exports = { annotateTree, resolveAlias, noteResolver };
