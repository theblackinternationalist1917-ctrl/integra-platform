/*
 * Where a link goes: `[[Note]]`, `[[Note#Heading]]`, `[[#Heading]]`, `[[Note#^block]]`, and
 * markdown links to notes (`[text](Other%20note.md#Part)`), resolved the way Obsidian does —
 * by name anywhere in the vault, then by path.
 */

import { headings } from './outline.js';
import { resolveFrom } from './previewWidgets.js';

/** `Note#Part#Sub` -> `{ name: 'Note', heading: 'Sub' }`; `Note#^id` -> `{ name, block }`. */
export function parseTarget(target) {
  const [name, ...parts] = target.trim().split('#');
  const last = parts.pop()?.trim() ?? '';
  return {
    name: name.trim(),
    heading: last && !last.startsWith('^') ? last : null,
    block: last.startsWith('^') ? last.slice(1) : null,
  };
}

/** The file a link names: an exact path first, then a note title, then a path without `.md`. */
export function findNote(name, files, context) {
  const source = context && files.find(f => f.path === context.from);
  if (source?.originalPath && typeof context.link === 'string') name = resolveFrom(source.originalPath, context.link) || name;
  // Exact spelling wins on Linux; a migrated target's old spelling precedes
  // folded/title lookup so A.md and a.md do not silently open the same identity.
  const exact = (value) => value === name || value?.replace(/\.md$/i, '') === name.replace(/\.md$/i, '');
  const unique = hits => hits.length === 1 ? hits[0] : null;
  const direct = files.find(f => exact(f.path));
  if (direct) return direct;
  const aliases = files.filter(f => f.originalPath && exact(f.originalPath));
  if (aliases.length) return unique(aliases);
  const wanted = name.toLowerCase().replace(/\.md$/i, '');
  const title = (path) => path.split('/').pop().replace(/\.md$/i, '').toLowerCase();
  const folded = files.find(f => f.path.toLowerCase() === `${wanted}.md` || f.path.toLowerCase() === wanted);
  if (folded) return folded;
  const oldPaths = files.filter(f => f.originalPath && f.originalPath.toLowerCase().replace(/\.md$/i, '') === wanted);
  if (oldPaths.length) return unique(oldPaths);
  const oldTitles = files.filter(f => f.originalPath && title(f.originalPath) === wanted.split('/').pop());
  if (oldTitles.length) return unique(oldTitles);
  return files.find((f) => title(f.path) === wanted.split('/').pop())
    || null;
}

/** The 1-based line a heading or block id is on in `text`, or null. */
export function lineOf(text, { heading, block }) {
  if (heading) {
    // Obsidian matches headings loosely: case and the punctuation it strips from links.
    const loose = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return headings(text).find((h) => loose(h.text) === loose(heading))?.line ?? null;
  }
  if (block) {
    const lines = text.split('\n');
    const at = lines.findIndex((l) => l.trimEnd().endsWith(`^${block}`));
    return at < 0 ? null : at + 1;
  }
  return null;
}
