'use strict';
/*
 * Editing a feed set (plan 01 §5.2): only the lines being changed are rewritten; every other byte of the
 * note — prose, comments, odd spacing — is left exactly as it was. A set is a person's note first.
 */
const { DOT, section } = require('./feedSetParse');

/** Render one source line from its pieces. */
function sourceLine({ title, url, feed, every, tag, watch, pattern, images, muted }) {
  let line = `- [${title}](${url})`;
  if (feed) line += ` ${DOT} feed: ${feed}`;
  if (watch) line += ` ${DOT} watch: ${watch}`;
  if (pattern) line += ` ${DOT} pattern: ${pattern}`;
  if (tag) line += ` ${DOT} tag: ${tag}`;
  if (every) line += ` ${DOT} every: ${every}`;
  if (images !== undefined) line += ` ${DOT} images: ${images ? 'on' : 'off'}`;
  if (muted !== undefined) line += ` ${DOT} muted: ${muted ? 'yes' : 'no'}`;
  return line;
}

/** Render one pinned-link line. */
function pinLine({ title, url, note, added }) {
  let line = `- [${title}](${url})`;
  if (note) line += ` ${DOT} note: ${note}`;
  if (added) line += ` ${DOT} added: ${added}`;
  return line;
}

/** Insert `text` into the `heading` section, after the last list line under it (or the heading itself). */
function insert(lines, heading, text) {
  const sec = section(lines, heading);
  let at;
  if (sec.start < 0) {
    // No such section: append a new one at the end of the note, preceded by a blank line.
    const out = [...lines];
    while (out.length && !out[out.length - 1].trim()) out.pop();
    out.push('', heading, text);
    return out.join('\n');
  }
  at = sec.start + 1;
  for (let i = at; i < lines.length; i += 1) {
    if (/^#{1,6}\s/.test(lines[i])) break;
    if (/^-\s+/.test(lines[i])) at = i + 1;
  }
  const out = [...lines];
  out.splice(at, 0, text);
  return out.join('\n');
}

/** Remove the source line whose address is `url`. Returns the same content when there is none. */
function removeSource(content, url) {
  const lines = String(content ?? '').split('\n');
  const out = lines.filter((l) => !(l.includes(`](${url})`) && l.trim().startsWith('-')));
  return out.length === lines.length ? content : out.join('\n');
}

/** Change one key on the source line at `url` (e.g. `muted`, `images`, `every`); `undefined` removes it. */
function setSourceKey(content, url, key, value) {
  const lines = String(content ?? '').split('\n');
  const i = lines.findIndex((l) => l.includes(`](${url})`) && l.trim().startsWith('-'));
  if (i < 0) return content;
  const base = lines[i].split(DOT)[0].trim();
  const parts = lines[i].split(DOT).slice(1).map((p) => p.trim()).filter((p) => {
    const k = /^([A-Za-z][\w-]*)/.exec(p)?.[1];
    return k !== key;
  });
  if (value !== undefined) parts.push(`${key}: ${value}`);
  lines[i] = [base, ...parts].join(` ${DOT} `);
  return lines.join('\n');
}

/** Rename the source line at `url`: only its `[title]` changes. */
function renameSource(content, url, title) {
  const clean = String(title ?? '').replace(/[[\]\n]/g, ' ').trim().slice(0, 120);
  if (!clean) return content;
  const lines = String(content ?? '').split('\n');
  const i = lines.findIndex((l) => l.includes(`](${url})`) && l.trim().startsWith('-'));
  if (i < 0) return content;
  lines[i] = lines[i].replace(/^(\s*-\s+\[)[^\]]*(\]\()/, (_m, open, close) => open + clean + close); // a function: `$` in a name stays literal
  return lines.join('\n');
}

/** A brand-new feed-set note, in the version-1 format. */
function newSet({ title }) {
  return [
    '---',
    'integra: feeds',
    'version: 1',
    `title: ${title}`,
    'refresh: 30m',
    '---',
    '',
    `# ${title}`,
    '',
    'Anything written here is yours. Integra reads only the two lists below.',
    '',
    '## Sources',
    '',
    '## Pinned links',
    '',
  ].join('\n');
}

module.exports = { sourceLine, pinLine, insert, removeSource, setSourceKey, renameSource, newSet };
