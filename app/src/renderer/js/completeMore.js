/*
 * The other two autocompletes Obsidian has: headings inside a link, and tags.
 *
 *   [[Note#   the headings of Note, deepest indented, to link straight to a section
 *   [[#       the headings of this note
 *   #ta       tags already in use — in this note and in every note's `tags:` — so a vault
 *             does not drift into `#todo`, `#to-do` and `#Todo` meaning one thing
 */

import { headings } from './outline.js';
import { findNote } from './wikilinks.js';
import * as vocabulary from './vocabulary.js';

const TAG_IN_TEXT = /(?:^|[^\w&#/])#([A-Za-z][\w/-]*)/g;

export function headingCompletion(getNotes, vault) {
  return async (context) => {
    const before = context.matchBefore(/\[\[[^\]\n|]*#[^\]\n|#]*/);
    if (!before) return null;
    const hash = before.text.indexOf('#');
    const name = before.text.slice(2, hash);
    let text = context.state.doc.toString();
    if (name) {
      const note = findNote(name, getNotes() || []);
      if (!note) return null;
      text = (await vault.read(note.path)).content;
    }
    const found = headings(text);
    if (!found.length) return null;
    const top = Math.min(...found.map((h) => h.level));
    return {
      from: before.from + hash + 1,
      options: found.map((h, i) => ({
        label: h.text,
        displayLabel: `${'  '.repeat(h.level - top)}${h.text}`,
        detail: `H${h.level}`,
        boost: -i, // document order, not alphabetical
        type: 'text',
      })),
      validFor: /^[^\]\n#|]*$/,
    };
  };
}

export function tagCompletion() {
  return (context) => {
    const before = context.matchBefore(/(?:^|[\s(])#[\w/-]*/);
    if (!before) return null;
    const start = before.text.indexOf('#');
    // `# ` at a line's start is a heading being typed, not a tag.
    if (!context.explicit && before.text.length - start < 2) return null;
    const tags = new Set();
    for (const m of context.state.doc.toString().matchAll(TAG_IN_TEXT)) tags.add(m[1]);
    for (const t of vocabulary.valuesFor('tags')) tags.add(String(t).replace(/^#/, ''));
    const typed = before.text.slice(start + 1);
    tags.delete(typed);
    if (!tags.size) return null;
    return {
      from: before.from + start + 1,
      options: [...tags].sort().map((t) => ({ label: t, type: 'keyword', detail: 'tag' })),
      validFor: /^[\w/-]*$/,
    };
  };
}
