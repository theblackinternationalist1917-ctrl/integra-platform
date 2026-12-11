'use strict';
/*
 * A feed set is an ordinary Markdown note (plan 01 §5.2). This parses exactly the two lists Integra owns —
 * `## Sources` and `## Pinned links` — and reads the frontmatter keys `integra`, `version`, `title` and
 * `refresh`. Everything else in the note belongs to the person and is left byte for byte.
 *
 * Grammar per line: `- [Title](address)` then zero or more ` · key: value` pairs. Unknown keys are kept and
 * ignored, so a newer Integra can add keys without breaking an older one; a line that does not parse is
 * reported as a fault and never rewritten or dropped.
 */
const DOT = '\u00b7';

const KNOWN_SOURCE = new Set(['feed', 'every', 'tag', 'watch', 'pattern', 'images', 'muted']);
const KNOWN_PIN = new Set(['note', 'added', 'image']);
const TRUE = new Set(['yes', 'on', 'true', '1']);

function frontmatter(lines) {
  if (!lines.length || lines[0].trim() !== '---') return { entries: new Map(), open: -1, close: -1 };
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') {
      const entries = new Map();
      for (let j = 1; j < i; j += 1) {
        const m = /^([A-Za-z_][\w .-]*):\s*(.*)$/.exec(lines[j]);
        if (m) entries.set(m[1], m[2].trim());
      }
      return { entries, open: 0, close: i };
    }
  }
  return { entries: new Map(), open: -1, close: -1 };
}

/** Split the ` · key: value · key: value` tail into a map; unknown keys land in `extra`. */
function keysOf(tail, known) {
  const keys = {};
  for (const part of tail.split(DOT).map((p) => p.trim()).filter(Boolean)) {
    const m = /^([A-Za-z][\w-]*)(?::\s*(.*))?$/.exec(part);
    if (!m) { keys[part] = 'yes'; continue; }
    const [, key, raw = 'yes'] = m;
    keys[key] = raw.trim();
  }
  return keys;
}

function booleans(entry, key) {
  entry[key] = entry[key] === undefined ? undefined : TRUE.has(String(entry[key]).toLowerCase());
}

/** Parse one list line. Returns an entry, or null when it is not a `- [text](url)` line. */
function lineEntry(line) {
  const m = /^-\s+\[([^\]]*)\]\(([^)\s]+)\)(.*)$/.exec(line);
  if (!m) return null;
  const [, title, url, tail] = m;
  return { title, url, tail: tail.trim() };
}

function section(lines, heading) {
  const i = lines.findIndex((l) => l.trim() === heading);
  if (i < 0) return { start: -1, lines: [] };
  const out = [];
  for (let j = i + 1; j < lines.length; j += 1) {
    if (/^#{1,6}\s/.test(lines[j])) break; // a later section ends this one
    out.push({ line: j, text: lines[j] });
  }
  return { start: i, lines: out };
}

/** `content` → the parsed set: `{ title, refresh, sources, pinned, faults }`. */
function parse(content) {
  const lines = String(content ?? '').split('\n');
  const fm = frontmatter(lines);
  const title = fm.entries.get('title') || '';
  const refresh = fm.entries.get('refresh') || '30m';

  const sources = [];
  const pinned = [];
  const faults = [];
  for (const [heading, list] of [['## Sources', sources], ['## Pinned links', pinned]]) {
    const { lines: rows } = section(lines, heading);
    for (const { line, text } of rows) {
      if (!text.trim() || text.trim().startsWith('#')) continue;
      const e = lineEntry(text);
      if (!e) { faults.push({ line: line + 1, text }); continue; }
      const entry = { title: e.title, url: e.url, extra: {} };
      const isPin = heading === '## Pinned links';
      for (const [key, value] of Object.entries(keysOf(e.tail, isPin ? KNOWN_PIN : KNOWN_SOURCE))) {
        if ((isPin ? KNOWN_PIN : KNOWN_SOURCE).has(key)) entry[key] = value;
        else entry.extra[key] = value;
      }
      booleans(entry, 'images');
      booleans(entry, 'muted');
      if (entry.every && !/^\d+[mhd]$/.test(entry.every)) delete entry.every;
      list.push(entry);
    }
  }
  return { title, refresh, sources, pinned, faults };
}

/** Is this note a feed set? The frontmatter marker, and nothing else. */
function isFeedSet(content) {
  const lines = String(content ?? '').split('\n');
  const fm = frontmatter(lines);
  return fm.entries.get('integra') === 'feeds';
}

module.exports = { parse, isFeedSet, frontmatter, section, keysOf, DOT };
