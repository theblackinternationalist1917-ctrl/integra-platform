/*
 * Footnotes, as Obsidian draws them: `[^id]` becomes a small superscript number, and the
 * `[^id]: text` that defines it starts with that number instead of its marker.
 *
 * Numbered by first reference in the note, not by the id written, so `[^note]` and `[^7]`
 * both read as the next number along. A definition nothing refers to keeps its own id.
 * Clicking a number goes to its definition; clicking a definition's number goes back.
 */

import { ChipWidget } from './previewWidgets.js';

/** `[^id]` anywhere but the head of a definition. */
const REF = /\[\^([^\]\s]+)\](?!:)/g;
/** `[^id]: text` at the start of a line. */
const DEF = /^\[\^([^\]\s]+)\]:[ \t]?/;

/** Every id's number, and where each definition is. Whole-note, because numbering is. */
export function scan(text) {
  const numbers = new Map();
  const defs = new Map();
  let offset = 0;
  for (const line of text.split('\n')) {
    const def = DEF.exec(line);
    if (def) defs.set(def[1], { at: offset, text: line.slice(def[0].length) });
    const body = def ? line.slice(def[0].length) : line;
    for (const m of body.matchAll(REF)) if (!numbers.has(m[1])) numbers.set(m[1], numbers.size + 1);
    offset += line.length + 1;
  }
  return { numbers, defs };
}

/** The first `[^id]` in the note that is a reference rather than a definition. */
export function firstRef(text, id) {
  for (const m of text.matchAll(REF)) {
    const lineStart = text.lastIndexOf('\n', m.index) + 1;
    if (m[1] === id && !(m.index === lineStart && text[m.index + m[0].length] === ':')) return m.index;
  }
  return -1;
}

/** Replacements for the footnote markers on the lines `from`..`to` of `state`. */
export function footnoteRanges(state, visibleRanges) {
  const text = state.doc.toString();
  if (!text.includes('[^')) return [];
  const { numbers, defs } = scan(text);
  const out = [];
  for (const { from, to } of visibleRanges) {
    const last = state.doc.lineAt(to).number;
    for (let n = state.doc.lineAt(from).number; n <= last; n += 1) {
      const line = state.doc.line(n);
      const def = DEF.exec(line.text);
      if (def) {
        const label = numbers.has(def[1]) ? `${numbers.get(def[1])}.` : `${def[1]}.`;
        out.push({ from: line.from, to: line.from + def[0].length, widget: new ChipWidget(label, 'footnote-def', def[1]) });
      }
      const start = def ? def[0].length : 0;
      for (const m of line.text.slice(start).matchAll(REF)) {
        const at = line.from + start + m.index;
        const body = defs.get(m[1])?.text ?? 'No definition yet';
        out.push({
          from: at,
          to: at + m[0].length,
          widget: new ChipWidget(String(numbers.get(m[1]) ?? m[1]), 'footnote', m[1], body),
        });
      }
    }
  }
  return out;
}
