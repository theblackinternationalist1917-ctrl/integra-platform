'use strict';
/*
 * Folding a change made on disk into a note's live text, without losing what arrived from
 * other members in the meantime.
 *
 * `base` is the text both sides last agreed on, `current` the live text (base plus edits
 * from others), `theirs` what is on disk now (base plus an outside edit: the assistant,
 * another editor, a relink). The outside edit is rebased over the others' edits and applied,
 * so both survive. It is the classic character-stream transform (retain / insert / delete,
 * as in ot.js); when both sides insert at one spot, the members' text comes first.
 *
 * Plain strings throughout, never a line-splitting document model: a CRLF note must come
 * back byte for byte.
 */
const fastDiff = require('fast-diff');

/*
 * Line mode, for files where every line is one record (an atlas layer's `.geojsonl`, `.jsonl`): every change is
 * whole lines out and whole lines in, newline included. Two members changing one record at once then leave two
 * complete lines — never one line spliced from both — which the atlas shows as "edited by two people".
 */
const LINE_FILE = /\.(?:geojsonl|jsonl)$/i;
const isLineFile = (relPath) => LINE_FILE.test(String(relPath || ''));
const PUA = 0xe000, PUA_SIZE = 6400;
const splitLines = (s) => s.match(/[^\n]*\n|[^\n]+$/g) || [];
function lineOps(a, b) {
  const la = splitLines(a), lb = splitLines(b), table = new Map();
  const code = (line) => { if (!table.has(line)) table.set(line, String.fromCharCode(PUA + table.size)); return table.get(line); };
  const ea = la.map(code).join(''), eb = lb.map(code).join('');
  if (table.size > PUA_SIZE) { // too many distinct lines to diff by code: changed middle as one block
    let p = 0; while (p < la.length && p < lb.length && la[p] === lb[p]) p++;
    let q = 0; while (q < la.length - p && q < lb.length - p && la[la.length - 1 - q] === lb[lb.length - 1 - q]) q++;
    const len = (lines) => lines.reduce((n, l) => n + l.length, 0);
    return [len(la.slice(0, p)), -len(la.slice(p, la.length - q)), lb.slice(p, lb.length - q).join(''), len(la.slice(la.length - q))].filter((op) => op !== 0 && op !== '');
  }
  const back = new Map([...table].map(([line, c]) => [c, line]));
  const ops = [];
  for (const [kind, text] of fastDiff(ea, eb)) {
    const lines = [...text].map((c) => back.get(c));
    const length = lines.reduce((n, l) => n + l.length, 0);
    if (!length) continue;
    ops.push(kind === 0 ? length : kind === -1 ? -length : lines.join(''));
  }
  return ops;
}

/** `a → b` as ops: a positive number retains, a negative one deletes, a string inserts. */
function opsBetween(a, b, { lines = false } = {}) {
  if (lines) return lineOps(a, b);
  const ops = [];
  for (const [kind, text] of fastDiff(a, b)) {
    if (!text) continue;
    ops.push(kind === 0 ? text.length : kind === -1 ? -text.length : text);
  }
  return ops;
}

const isRetain = (op) => typeof op === 'number' && op > 0;
const isDelete = (op) => typeof op === 'number' && op < 0;
const isInsert = (op) => typeof op === 'string';

/** `b` rewritten to apply after `a` (both made against the same base). */
function transform(a, b) {
  const out = [];
  let i = 0, j = 0;
  let op1 = a[i++], op2 = b[j++];
  while (op1 !== undefined || op2 !== undefined) {
    if (isInsert(op1)) { out.push(op1.length); op1 = a[i++]; continue; }
    if (isInsert(op2)) { out.push(op2); op2 = b[j++]; continue; }
    if (op1 === undefined || op2 === undefined) throw new Error('Changes do not share a base');
    const len1 = Math.abs(op1), len2 = Math.abs(op2), m = Math.min(len1, len2);
    if (isRetain(op1) && isRetain(op2)) out.push(m);
    else if (isRetain(op1) && isDelete(op2)) out.push(-m);
    // retain/delete and delete/delete: the text is gone already; nothing to do.
    op1 = len1 > m ? (op1 > 0 ? op1 - m : op1 + m) : a[i++];
    op2 = len2 > m ? (op2 > 0 ? op2 - m : op2 + m) : b[j++];
  }
  return out;
}

/** Apply ops to a string (for tests and for checking a merge). */
function applyToString(text, ops) {
  let at = 0, out = '';
  for (const op of ops) {
    if (isRetain(op)) { out += text.slice(at, at + op); at += op; }
    else if (isDelete(op)) at -= op;
    else out += op;
  }
  return out + text.slice(at);
}

/** Apply ops to a Y.Text in one transaction tagged `origin`. */
function applyToYText(ytext, ops, origin) {
  ytext.doc.transact(() => {
    let at = 0;
    for (const op of ops) {
      if (isRetain(op)) at += op;
      else if (isDelete(op)) ytext.delete(at, -op);
      else { ytext.insert(at, op); at += op.length; }
    }
  }, origin);
}

/** Make the live text include the disk's change since `base`; returns the merged text. */
function mergeInto(ytext, base, theirs, origin, { lines = false } = {}) {
  const current = ytext.toString();
  if (theirs === base || theirs === current) return current;
  const ops = current === base
    ? opsBetween(base, theirs, { lines })
    : transform(opsBetween(base, current, { lines }), opsBetween(base, theirs, { lines }));
  applyToYText(ytext, ops, origin);
  return ytext.toString();
}

/** The same three-way merge on strings: the assistant's accepted edit over live text. */
function mergeStrings(base, current, theirs) {
  if (theirs === base || theirs === current) return current;
  if (current === base) return theirs;
  return applyToString(current, transform(opsBetween(base, current), opsBetween(base, theirs)));
}

module.exports = { opsBetween, transform, applyToString, applyToYText, mergeInto, mergeStrings, isLineFile };
