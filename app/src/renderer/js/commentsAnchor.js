/*
 * Where a comment sits in a note. A comment is anchored by two relative positions into the note's
 * shared text (Yjs): they follow their passage as the note is edited around it, by anyone. Its
 * `quote` is the passage's own words — the way back when the positions point at nothing, which is
 * what a permission checkpoint leaves (it rebuilds each note's text, so the old positions are gone).
 */
import * as Y from 'yjs';

const words = (text) => text.trim().split(/\s+/).filter(Boolean);
const escape = (word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The anchor to store for the passage `from`–`to` of `ytext`: `{s, e, o}`. */
export function anchorFor(ytext, from, to) {
  return {
    s: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, from, 0)),
    e: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, to, -1)),
    o: from,
  };
}

function followed(ytext, anchor) {
  try {
    const s = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(anchor.s), ytext.doc);
    const e = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(anchor.e), ytext.doc);
    if (s?.type === ytext && e?.type === ytext && s.index < e.index) return { from: s.index, to: e.index };
  } catch { /* positions that do not parse point at nothing */ }
  return null;
}

/** Where `quote` is in `text`, whatever its spacing, nearest to `near`. */
function found(text, quote, near) {
  const parts = words(quote);
  if (!parts.length) return null;
  const find = new RegExp(parts.map(escape).join('\\s+'), 'g');
  let best = null;
  for (const m of text.matchAll(find)) {
    if (!best || Math.abs(m.index - near) < Math.abs(best.from - near)) best = { from: m.index, to: m.index + m[0].length };
  }
  return best;
}

/** The passage a thread is about, in `text` (the note as it is now): `{from, to}`, or null when it cannot be found. */
export function locate(ytext, text, { anchor, quote }) {
  return followed(ytext, anchor) || found(text, quote, anchor.o || 0);
}
