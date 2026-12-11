'use strict';
/*
 * Notes that are the app's own machinery: feed sets (`integra: feeds`, news/newsSets.js). They stay ordinary notes in
 * the vault, so they sync, are encrypted with it and can still be opened by path, but the window never lists them:
 * not in the file tree (or the quick switcher, which reads it) and not in search. A folder left with nothing to show
 * because of them is left out too; one the person made empty stays. News items saved as notes are the person's own
 * (`integra: saved-news`) and show like any note.
 */

/** The vault-relative paths to keep out of sight. */
async function hiddenPaths(index, nodes, options) {
  if (nodes) return require('./hiddenNoteHeaders').hiddenHeaders(index, nodes, options);
  return new Set(await index.filesWith('integra', 'feeds').catch(() => []));
}

/** `nodes` (vault.tree's shape) without hidden notes, or folders that only held them. */
function pruneTree(nodes, hidden) {
  if (!hidden.size) return nodes;
  const out = [];
  for (const node of nodes) {
    if (node.kind !== 'dir') { if (!hidden.has(node.path)) out.push(node); continue; }
    const children = pruneTree(node.children || [], hidden);
    if (children.length || !(node.children || []).length) out.push(children.length === (node.children || []).length ? node : { ...node, children });
  }
  return out;
}

module.exports = { hiddenPaths, pruneTree };
