'use strict';
/**
 * The vault's own link graph: what a note links to, and what links back at it.
 *
 * This is the pure half of the index's link knowledge — parsing wikilinks out of a note's text,
 * the key two sides of a link agree on, and the `vault.links` answer assembled from the per-note
 * records an index already keeps. It was moved out of vaultIndex.js by hand when that file crossed
 * the app's 400-line ceiling, and re-exported from there so every existing import keeps working.
 *
 * The reference for all of it is the harness's `hostnav.py`, which a Python host answers
 * `vault.links` with, and this mirrors its `key_of` / `links_in` / `links` rule for rule: the same
 * key, the same fenced-code exclusion, the same self-exclusion, the same refusal to resolve an
 * ambiguous link, and the same naming of a note that could not be read.
 *
 * The corpus is defined in both suites — `tests/test_runtime_links.py`'s `SHARED` there and
 * `test/vaultLinks.test.js`'s `FIXTURE` here — with the same expected readings, so a drift in
 * either implementation shows up as a red test. It is two copies that agree *by construction*, not
 * one artifact both read, and nothing refuses the day they stop agreeing; loading a single corpus
 * from both suites is queued rather than implied by this comment.
 */

/** `[[target]]`, `[[target|alias]]`, `[[target#heading]]`. */
const WIKILINK = /\[\[([^\]\n|#]+)(?:#[^\]\n|]*)?(?:\|([^\]\n]*))?\]\]/g;
const FENCE = /^\s*(```|~~~)/;
/** Context lines are for recognising a mention, not for reading it in full. */
const CONTEXT_CHARS = 240;

/**
 * A link target reduced to the key both sides agree on.
 *
 * `[[Some note]]`, `[[notes/Some note]]` and `[[some note.md]]` are the same note, so the
 * key is the lowercased basename without its extension. Two notes with the same basename in
 * different folders therefore share a key — the same ambiguity the editor's own wikilink
 * opener has, and resolving it differently in the two places would be worse than the
 * ambiguity itself.
 */
function keyOf(target) {
  const base = target.trim().split(/[/\\]/).pop() || '';
  return base.replace(/\.(md|markdown|txt|pdf)$/i, '').trim().toLowerCase();
}

/**
 * The part of one line around a single link, and where that link starts inside it.
 *
 * A short line is cited whole. A long one is cited as a span that *holds* the link rather than as
 * its first `CONTEXT_CHARS` characters: a mention that leaves out the link it stands for cites
 * nothing, and a link at column 250 of a long line would otherwise be quoted from the line's head.
 * The reference host (hostnav.py `_mention`) draws the same span, so the two hosts cite one line
 * the same way.
 */
function mentionOf(line, at, end) {
  if (line.length <= CONTEXT_CHARS) return [line.trim(), at - (line.length - line.trimStart().length)];
  const start = Math.max(0, at - Math.floor(CONTEXT_CHARS / 3));
  const stop = Math.min(line.length, Math.max(end, start + CONTEXT_CHARS));
  const span = line.slice(start, stop);
  // `trim()` shortens the span by its leading whitespace, so the offset has to come off with it:
  // a consumer following `at` into the cited text otherwise lands past a link the span still holds.
  return [span.trim(), at - start - (span.length - span.trimStart().length)];
}

/**
 * Every wikilink in a document, with the line each was found on.
 *
 * Fenced code is skipped: `[[this]]` inside a code block is an example of a link, not one.
 */
function linksIn(content) {
  const found = [];
  const lines = content.split('\n');
  let fence = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const opener = FENCE.exec(line);
    if (opener) {
      // A fence closes only on its own marker, so ``` inside a ~~~ block stays content.
      if (!fence) fence = opener[1];
      else if (opener[1] === fence) fence = null;
      continue;
    }
    if (fence) continue;

    WIKILINK.lastIndex = 0;
    let match = WIKILINK.exec(line);
    while (match) {
      const key = keyOf(match[1]);
      // `[[ ]]` parses as a link to nothing. It is not one, and letting it through would
      // put every whitespace-only link in the vault into a single bucket keyed on ''.
      if (!key) { match = WIKILINK.exec(line); continue; }
      const [text, at] = mentionOf(line, match.index, match.index + match[0].length);
      found.push({
        key,
        target: match[1].trim(),
        alias: match[2]?.trim() || null,
        line: i + 1,
        text,
        at,
      });
      match = WIKILINK.exec(line);
    }
  }
  return found;
}

/**
 * The `vault.links` answer for one note: the [[wikilinks]] written in it, then the lines of other
 * notes that link to it. One edge per mention, naming the note its line is written in, that note's
 * revision, the note at the far end and the line, with the span of that line holding the link.
 *
 * Candidates come from `listed` — the note *identities* the index's walk listed, before any read —
 * and not from the parsed records in `files`. The index drops a note whose text it could not read,
 * so a candidate set built from those records silently resolves an ambiguity toward whichever twin
 * happened to read: a link naming two notes the vault holds comes back as one definite destination.
 * A note's identity is a fact about the folder, not about whether the read succeeded.
 *
 * A link that names a note the vault holds more than once is **not resolved**: `other` is null and
 * `ambiguous` lists the candidates, because picking one would invent a destination the writer did
 * not write. The index's `backlinks` groups by key and reports no ambiguity, so answering from it
 * alone would re-introduce exactly that. The same rule applies to an incoming line when the note it
 * reaches is itself one of two notes sharing a key. A link that names no note at all is counted in
 * `unresolved`, never dropped, and a listed note that could not be read is named in `unreadable` so
 * an empty answer is not mistaken for "nothing points here".
 *
 * Outgoing edges keep the order they appear in; incoming ones are sorted by note then line. A note
 * missing from the index, or a document (whose lines are not the file's), is refused rather than
 * answered with an empty graph.
 */
function linksOf(listed, files, relPath, limit = 200) {
  const own = files.get(relPath);
  if (!own || own.document) throw new Error(`${relPath} is not a note this vault holds`);
  const mine = keyOf(relPath);
  const known = [...listed].sort();

  // Which notes each key resolves to: more than one is the ambiguity, and it is not resolved here.
  const byKey = new Map();
  for (const notePath of known) {
    const key = keyOf(notePath);
    const list = byKey.get(key);
    if (list) list.push(notePath); else byKey.set(key, [notePath]);
  }
  const here = byKey.get(mine) ?? [relPath];

  const outgoing = [];
  let unresolved = 0;
  for (const link of own.links) {
    const targets = byKey.get(link.key) ?? [];
    const edge = { direction: 'out', path: relPath, revision: own.revision,
      other: targets.length === 1 ? targets[0] : null, target: link.target,
      line: link.line, text: link.text, at: link.at };
    if (!targets.length) unresolved += 1;
    else if (targets.length > 1) edge.ambiguous = [...targets];
    outgoing.push(edge);
  }

  const incoming = [];
  const unreadable = [];
  for (const notePath of known) {
    if (notePath === relPath) continue;                       // a note never lists itself
    const record = files.get(notePath);
    // Listed but not read: named below rather than dropped, so an empty answer that means "I could
    // not look" is never read as "nothing points here".
    if (!record) { unreadable.push(notePath); continue; }
    if (record.document) continue;                            // a document's lines are not the file's
    for (const link of record.links) {
      if (link.key !== mine) continue;
      const edge = { direction: 'in', path: notePath, revision: record.revision,
        other: here.length === 1 ? relPath : null, target: link.target,
        line: link.line, text: link.text, at: link.at };
      if (here.length > 1) edge.ambiguous = [...here];
      incoming.push(edge);
    }
  }
  incoming.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);

  const total = outgoing.length + incoming.length;
  const answer = { path: relPath, revision: own.revision,
    links: [...outgoing, ...incoming].slice(0, limit),
    total_outgoing: outgoing.length, total_incoming: incoming.length, unresolved };
  const said = [];
  if (total > answer.links.length) {
    said.push(`${total} links around this note; the first ${answer.links.length} are listed.`);
  }
  if (unreadable.length) {
    answer.unreadable = unreadable;
    said.push(`${unreadable.length} note(s) could not be read, so what links here is incomplete: ${unreadable.slice(0, 5).join(', ')}`);
  }
  if (said.length) answer.note = said.join(' ');
  return answer;
}

module.exports = { WIKILINK, FENCE, CONTEXT_CHARS, keyOf, mentionOf, linksIn, linksOf };
