/*
 * A line diff, for the histories: which lines went, which came, and a little context around
 * each change. The unchanged start and end are trimmed before the comparison, so a long note
 * with one edited paragraph compares one paragraph.
 */

/** `[{ type: 'same'|'add'|'del', text }]` from `before` to `after`. */
export function diffLines(before, after) {
  const a = before ? before.split('\n') : [];
  const b = after ? after.split('\n') : [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  const middle = [];
  if (x.length * y.length > 4_000_000) {
    // Too large to align line by line: shown as the old block, then the new.
    for (const text of x) middle.push({ type: 'del', text });
    for (const text of y) middle.push({ type: 'add', text });
  } else {
    // Longest common subsequence, by table; walked back into a sequence of changes.
    const n = x.length;
    const m = y.length;
    const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        table[i][j] = x[i] === y[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && x[i] === y[j]) { middle.push({ type: 'same', text: x[i] }); i += 1; j += 1; }
      // The old line first, as diffs are read.
      else if (i < n && (j >= m || table[i + 1][j] >= table[i][j + 1])) { middle.push({ type: 'del', text: x[i] }); i += 1; }
      else { middle.push({ type: 'add', text: y[j] }); j += 1; }
    }
  }
  return [
    ...a.slice(0, start).map((text) => ({ type: 'same', text })),
    ...middle,
    ...a.slice(endA).map((text) => ({ type: 'same', text })),
  ];
}

/**
 * The changes with `context` unchanged lines around each, and `…` where more is skipped:
 * `[{ type, text }]` with `type: 'gap'` for the skips.
 */
export function hunks(lines, context = 2) {
  const keep = new Set();
  lines.forEach((l, i) => {
    if (l.type === 'same') return;
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k += 1) keep.add(k);
  });
  const out = [];
  let skipped = 0;
  lines.forEach((l, i) => {
    if (keep.has(i)) {
      if (skipped) { out.push({ type: 'gap', text: `${skipped} unchanged line${skipped === 1 ? '' : 's'}` }); skipped = 0; }
      out.push(l);
    } else skipped += 1;
  });
  if (skipped && out.length) out.push({ type: 'gap', text: `${skipped} unchanged line${skipped === 1 ? '' : 's'}` });
  return out;
}
