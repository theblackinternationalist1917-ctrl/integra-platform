/*
 * Fuzzy matching for the palette.
 *
 * The thing that separates a search box people use from one they abandon is not whether it
 * finds the match — a subsequence test finds it — but whether the match they meant is
 * *first*. `notes/meeting.md` and `m/e/e/t/i/n/g.md` both contain "meeting" as a
 * subsequence; only one of them is what anyone typing "meeting" wants.
 *
 * So this scores rather than filters, and the scoring is about where the matched characters
 * fell: at the start of a word, in an unbroken run, in the filename rather than the folder.
 * Those three account for nearly all of the difference.
 *
 * Full dynamic programming rather than a greedy scan. Greedy takes the first `e` it sees and
 * cannot reconsider, so "mte" against "meeting-notes/template" matches the wrong `e` and
 * scores the result far below what it should be. Paths are short; the table is cheap.
 */

/** A character that starts a word — everything after one of these, and index 0. */
const SEPARATOR = /[/\\\-_. ]/;

const BASE = 1;
const START = 18; // the very first character of the text
const BOUNDARY = 14; // just after a separator
const CAMEL = 10; // a capital following a lowercase
// Deliberately above BOUNDARY. Every character of `a-b-c` sits at a word start, so with a
// smaller run bonus it outscored the literal `abc` for the query "abc" — which is the wrong
// answer no matter how defensible the arithmetic. An unbroken run is the strongest evidence
// there is that this is the thing being typed.
const CONSECUTIVE = 16; // adjacent to the previous matched character
const GAP = -1; // per character skipped between matches
const LEADING_GAP = -2; // per character skipped before the first match, capped below
const LEADING_CAP = -12;

/** What a match at `index` is worth before any run or gap adjustment. */
function positionBonus(text, index) {
  if (index === 0) return START;
  const previous = text[index - 1];
  if (SEPARATOR.test(previous)) return BOUNDARY;
  if (previous === previous.toLowerCase() && text[index] !== text[index].toLowerCase()) {
    return CAMEL;
  }
  return 0;
}

/**
 * Score `query` against `text`.
 *
 * @returns {null | {score:number, matches:number[]}} null when `query` is not a subsequence
 *   of `text`; otherwise the score and the indices that matched, for highlighting.
 */
export function match(query, text) {
  if (!query) return { score: 0, matches: [] };
  const q = query.toLowerCase();
  const lower = text.toLowerCase();
  const n = q.length;
  const m = text.length;
  if (n > m) return null;

  // best[i][j]: the best score for matching query[0..i] with query[i] landing on text[j].
  // `from[i][j]` is the j of the previous character on that best path, for the traceback.
  const best = Array.from({ length: n }, () => new Float64Array(m).fill(-Infinity));
  const from = Array.from({ length: n }, () => new Int32Array(m).fill(-1));

  for (let j = 0; j < m; j += 1) {
    if (lower[j] !== q[0]) continue;
    best[0][j] = BASE + positionBonus(text, j) + Math.max(LEADING_CAP, j * LEADING_GAP);
  }

  for (let i = 1; i < n; i += 1) {
    // `running` carries the best score reachable from any earlier position, so each cell is
    // O(1) rather than a scan back over the row.
    let running = -Infinity;
    let runningAt = -1;
    for (let j = i; j < m; j += 1) {
      const candidate = best[i - 1][j - 1];
      if (candidate > -Infinity && candidate > running) {
        running = candidate;
        runningAt = j - 1;
      }
      if (lower[j] !== q[i]) {
        // A character that does not match still widens the gap for whoever comes later.
        if (running > -Infinity) running += GAP;
        continue;
      }
      if (running === -Infinity) continue;

      const adjacent = best[i - 1][j - 1];
      const bonus = positionBonus(text, j);
      // Taking the adjacent cell when it is a genuine run beats the running best often
      // enough to be worth checking explicitly rather than folding into the gap penalty.
      const viaRun = adjacent > -Infinity ? adjacent + CONSECUTIVE + BASE + bonus : -Infinity;
      const viaGap = running + BASE + bonus;

      if (viaRun >= viaGap) {
        best[i][j] = viaRun;
        from[i][j] = j - 1;
      } else {
        best[i][j] = viaGap;
        from[i][j] = runningAt;
      }
    }
  }

  let end = -1;
  let top = -Infinity;
  for (let j = 0; j < m; j += 1) {
    if (best[n - 1][j] > top) {
      top = best[n - 1][j];
      end = j;
    }
  }
  if (end < 0 || top === -Infinity) return null;

  const matches = new Array(n);
  let j = end;
  for (let i = n - 1; i >= 0; i -= 1) {
    matches[i] = j;
    j = from[i][j];
  }
  return { score: top, matches };
}

/**
 * Score a path, weighting the filename above the folders it sits in.
 *
 * Typing "meet" nearly always means a note called that, not any note inside a folder called
 * that — but the folder should still be searchable, which is why this takes the better of
 * the two rather than only looking at the name.
 */
export function matchPath(query, path) {
  const whole = match(query, path);
  // With no query nothing matched, so there is no filename to have matched *in* — adding
  // the bonus anyway scored every note in a folder above every note at the vault root, and
  // quietly outranked the recency order that was supposed to decide an empty query.
  if (!query) return whole;

  const cut = path.lastIndexOf('/') + 1;
  if (!cut) return whole;

  const name = match(query, path.slice(cut));
  if (!name) return whole;
  // Shifted back into the full path's coordinates so the caller highlights one string.
  const shifted = { score: name.score + BOUNDARY, matches: name.matches.map((i) => i + cut) };
  return !whole || shifted.score >= whole.score ? shifted : whole;
}

/**
 * Rank `items` against `query`, dropping what does not match at all.
 *
 * @param {Array} items
 * @param {(item:any)=>string} text the string to match against
 * @param {object} [options] `sort` compares two equally-scored items, so an empty query
 *   still lands in a deliberate order rather than in whatever order the caller built.
 */
export function rank(query, items, text, { sort, paths = false } = {}) {
  const scorer = paths ? matchPath : match;
  const scored = [];
  for (const item of items) {
    const found = scorer(query, text(item));
    if (found) scored.push({ item, ...found });
  }
  scored.sort((a, b) => b.score - a.score || (sort ? sort(a.item, b.item) : 0));
  return scored;
}
