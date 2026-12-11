'use strict';
/**
 * Retrieval: turning a question into the `hits` the assistant's engine is given.
 *
 * This replaces a substring scan that read every file in the vault on every question. The
 * scan was honest about itself — its own comment called the 400-file cap a cap and not a fix
 * — but it was the slowest thing in the app and it ranked by how many query words appeared
 * at all, which is barely ranking.
 *
 * What is here is BM25 over a term index built during the scan the vault index already does.
 * Two things make it worth the code over a simpler count:
 *
 *   **Rare words carry more than common ones.** A question about "primitive accumulation"
 *   should not be outranked by a note that says "the" more often. That is the `idf` term.
 *
 *   **A long note is not a better match for saying a word twice.** Without length
 *   normalisation every long note beats every short one, which in a vault of mixed clippings
 *   and one-line captures is exactly backwards. That is `b`.
 *
 * Ranking is ours; deciding what to *do* with the ranking is the engine's. This hands over
 * candidates without their scores — a number no verifier produced has no business in what the
 * verifier reads.
 */

/*
 * Words, as a reader would count them. Letters and digits, with apostrophes and hyphens
 * kept inside a word so `well-known` and `don't` are one term each rather than two or three.
 * Unicode-aware, because a vault of quotations is not all ASCII.
 */
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

/** Below this a term is noise in every document and costs more to score than it is worth. */
const MIN_TERM = 2;

/* BM25's two knobs, at the values the literature settles on. `k1` sets how fast a repeated
 * word stops adding; `b` how hard length is normalised. */
const K1 = 1.2;
const B = 0.75;

/*
 * Chinese and Japanese are written without spaces, so WORD sees a whole sentence as one
 * "word" and a search for a word inside it finds nothing. Such runs are indexed as
 * overlapping pairs of characters instead — 剰余価値 as 剰余, 余価, 価値 — the approach
 * Lucene's CJK analyzer takes: a query is split the same way, and its pairs then match
 * wherever the word appears. A lone character stays a term of its own. Korean is included
 * because its words, though spaced, are often compounds searched by their parts.
 */
const CJK_CHARS = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}';
const HAS_CJK = new RegExp(`[${CJK_CHARS}]`, 'u');
const CJK_PIECES = new RegExp(`([${CJK_CHARS}]+)`, 'u');   // capturing, so split() keeps the runs

/** A run of CJK characters as overlapping pairs; a single character as itself. */
function bigrams(run) {
  const chars = [...run];
  if (chars.length === 1) return chars;
  const pairs = [];
  for (let i = 0; i < chars.length - 1; i++) pairs.push(chars[i] + chars[i + 1]);
  return pairs;
}

/** The words in `text`, lowercased. */
function tokenize(text) {
  const out = [];
  for (const [word] of String(text).matchAll(WORD)) {
    const lower = word.toLowerCase();
    if (!HAS_CJK.test(lower)) {
      if (lower.length >= MIN_TERM) out.push(lower);
      continue;
    }
    // Mixed text such as "Marx的" — the CJK runs as pairs, the rest as ordinary words.
    for (const piece of lower.split(CJK_PIECES)) {
      if (!piece) continue;
      if (HAS_CJK.test(piece)) out.push(...bigrams(piece));
      else if (piece.length >= MIN_TERM) out.push(piece);
    }
  }
  return out;
}

/**
 * A document's term counts and its length.
 *
 * Counts rather than positions: positions would buy phrase search, and phrase search is a
 * different feature with its own memory cost. What is stored per note is proportional to its
 * *vocabulary*, not to its length.
 */
function indexText(content) {
  const terms = new Map();
  const words = tokenize(content);
  for (const word of words) terms.set(word, (terms.get(word) ?? 0) + 1);
  return { terms, length: words.length };
}

/**
 * Score every document that contains at least one query term.
 *
 * @param {string} query
 * @param {Map<string, {terms: Map<string, number>, length: number}>} documents
 * @param {object} [options] `titleOf(path)` lets a title match count for more than a body
 *   match — the note called "Primitive accumulation" is almost always the one meant by a
 *   question about it, however many times the phrase appears elsewhere.
 * @returns {Array<{path: string, score: number, terms: string[]}>} best first
 */
function score(query, documents, { titleOf, titleBoost = 2.2 } = {}) {
  const queryTerms = [...new Set(tokenize(query))];
  if (!queryTerms.length || !documents.size) return [];

  const total = documents.size;
  let totalLength = 0;
  for (const doc of documents.values()) totalLength += doc.length;
  const averageLength = totalLength / total || 1;

  // How many documents each query term appears in, which is the whole of `idf`.
  const frequency = new Map();
  for (const term of queryTerms) {
    let count = 0;
    for (const doc of documents.values()) if (doc.terms.has(term)) count += 1;
    frequency.set(term, count);
  }

  // The +0.5s keep a term that appears in every document at a small positive weight rather
  // than at zero, so a one-word query still ranks rather than returning nothing.
  const idf = (term) => {
    const df = frequency.get(term) ?? 0;
    return Math.log(1 + (total - df + 0.5) / (df + 0.5));
  };

  const results = [];
  for (const [path, doc] of documents) {
    let sum = 0;
    const matched = [];
    for (const term of queryTerms) {
      const tf = doc.terms.get(term) ?? 0;
      if (!tf) continue;
      matched.push(term);
      const norm = tf + K1 * (1 - B + (B * doc.length) / averageLength);
      sum += idf(term) * ((tf * (K1 + 1)) / norm);
    }

    /*
     * The title scores in its own right rather than multiplying the body's score.
     *
     * A multiplier cannot rescue a zero, and a note called "Primitive accumulation" whose
     * body never repeats the phrase is exactly the note that question is about — under a
     * multiplier it was scoring nothing and being dropped before it could be ranked. Each
     * title hit is worth `titleBoost` occurrences, weighted by the same idf as the body, so
     * a rare word in a title still counts for more than a common one.
     */
    if (titleOf) {
      const title = new Set(tokenize(titleOf(path)));
      for (const term of queryTerms) {
        if (!title.has(term)) continue;
        sum += idf(term) * titleBoost;
        if (!matched.includes(term)) matched.push(term);
      }
    }

    if (!matched.length) continue;
    results.push({ path, score: sum, terms: matched });
  }

  results.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return results;
}

/**
 * The window of `content` around its best run of query terms.
 *
 * Centred on the densest match rather than on the first one: the first occurrence is often
 * in a heading or a link and says nothing, while the passage that mentions two of the query
 * words close together is the one that explains why this note came back.
 */
function excerpt(content, terms, span = 320) {
  if (!terms.length) return content.slice(0, span).trim();
  const lower = content.toLowerCase();

  const positions = [];
  for (const term of terms) {
    let at = lower.indexOf(term);
    while (at !== -1 && positions.length < 400) {
      positions.push(at);
      at = lower.indexOf(term, at + term.length);
    }
  }
  if (!positions.length) return content.slice(0, span).trim();
  positions.sort((a, b) => a - b);

  // The window containing the most hits, by a single pass over the sorted positions.
  let best = positions[0];
  let bestCount = 0;
  let start = 0;
  for (let end = 0; end < positions.length; end += 1) {
    while (positions[end] - positions[start] > span) start += 1;
    const count = end - start + 1;
    if (count > bestCount) {
      bestCount = count;
      best = positions[start];
    }
  }

  // Snapped to whole lines (bounded), so an excerpt never ends mid-word: "Ben is the treasur"
  // could be verified by nothing, and sent the assistant back for a full read.
  let from = Math.max(0, best - span / 4);
  let to = Math.min(content.length, from + span);
  const lineStart = content.lastIndexOf('\n', from);
  if (from - (lineStart + 1) <= 120) from = lineStart + 1;
  const lineEnd = content.indexOf('\n', to);
  to = lineEnd === -1 ? (content.length - to <= 160 ? content.length : to) : (lineEnd - to <= 160 ? lineEnd : to);
  return content.slice(from, to).trim();
}

/**
 * A note as passages: paragraphs merged up to ~1,000 characters, a longer paragraph cut into
 * ~1,000-character pieces at sentence ends. Offsets into `content`, so a passage is verbatim.
 */
function passages(content, size = 1000) {
  const spans = [];
  for (const m of content.matchAll(/\S[\s\S]*?(?=\n\s*\n|$(?![\s\S]))/g)) {
    let s = m.index; const e = m.index + m[0].length;
    while (e - s > size * 1.5) {
      const cut = content.lastIndexOf('. ', s + size * 1.1);
      const at = cut > s + size * 0.6 ? cut + 1 : s + size;
      spans.push([s, at]); s = at;
      while (s < e && /\s/.test(content[s])) s += 1;
    }
    spans.push([s, e]);
  }
  const out = [];
  for (const [s, e] of spans) {
    const last = out[out.length - 1];
    if (last && e - last[0] <= size) last[1] = e; else out.push([s, e]);
  }
  return out;
}

/**
 * The passages that best answer `query`, among the notes in `candidates` ([{path, content}]).
 *
 * Retrieval in two stages: the note-level ranking above picks the candidates; here each
 * candidate is split into passages and those are ranked with BM25, using the whole vault's
 * document frequencies (`documents`) so a rare word still counts for more. Each passage is
 * scored with its note's title in front of it, as a reader sees it.
 */
function rankPassages(query, candidates, documents, { titleOf = () => '', limit = 8 } = {}) {
  const queryTerms = [...new Set(tokenize(query))];
  if (!queryTerms.length) return [];
  const total = documents.size || 1;
  const idf = new Map(queryTerms.map(term => {
    let df = 0;
    for (const doc of documents.values()) if (doc.terms.has(term)) df += 1;
    return [term, Math.log(1 + (total - df + 0.5) / (df + 0.5))];
  }));
  const scored = [];
  for (const { path, content } of candidates) {
    const title = titleOf(path);
    for (const [start, end] of passages(content)) {
      const words = tokenize(title + '\n' + content.slice(start, end));
      const counts = new Map();
      for (const word of words) if (idf.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
      if (counts.size) scored.push({ path, start, end, length: words.length, counts });
    }
  }
  const average = scored.reduce((n, p) => n + p.length, 0) / (scored.length || 1);
  for (const p of scored) {
    p.score = 0;
    for (const [term, tf] of p.counts) p.score += idf.get(term) * (tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * p.length) / average));
  }
  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.start - b.start);
  return scored.slice(0, limit).map(({ path, start, end, score }) => ({ path, start, end, score }));
}

module.exports = { tokenize, indexText, score, excerpt, passages, rankPassages };
