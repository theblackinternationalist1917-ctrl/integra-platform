/*
 * What the renderer knows about the note list.
 *
 * Retrieval itself has moved to the main process, where the vault index already holds a term
 * index built during the scan it was doing anyway — `api.vault.search` returns hits in the
 * shape `project_vault_turn` wants, ranked and excerpted, without the renderer opening a
 * single file. What is left here is the two helpers that turn a tree into a flat list of
 * notes and a path into a title.
 */

/** `notes/On the succession.md` -> `On the succession`. */
export function titleOf(path) {
  return path ? path.split('/').pop().replace(/\.(md|markdown|txt)$/i, '') : null;
}

/** Every editable file in a tree, depth first; with `all`, every file. */
export function flatten(nodes, out = [], all = false) {
  for (const node of nodes) {
    if (node.kind === 'dir') flatten(node.children || [], out, all);
    else if (all || node.editable) out.push(node);
  }
  return out;
}


const IMAGE = /\.(png|jpe?g|gif|webp|svg|avif|bmp|tiff?|heic)$/i;

/**
 * The tree without attachments: the media folder, and image files wherever they sit. A
 * folder that held nothing but images goes too, rather than showing as an empty folder.
 * Ctrl+Shift+M brings them all back.
 */
export function withoutMedia(nodes, mediaDir) {
  const out = [];
  for (const node of nodes) {
    if (node.kind === 'dir') {
      if (node.path === mediaDir) continue;
      const children = withoutMedia(node.children || [], mediaDir);
      if (children.length || !(node.children || []).length) out.push({ ...node, children });
    } else if (!IMAGE.test(node.path)) out.push(node);
  }
  return out;
}
