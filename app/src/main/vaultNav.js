'use strict';
/*
 * Navigation for the assistant, the way Claude Code and Codex move through a code base: list files
 * by name (a glob), and find every line that contains some text (a grep). Read-only. The engine
 * turns grep hits into cited evidence; these functions only find them.
 */
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const ripgrep = require('./ripgrep');
const sealedGrep = require('./sealedGrep');

const hash = text => crypto.createHash('sha256').update(text).digest('hex');
const folded = text => text.replace(/\s+/g, ' ').toLowerCase();

/** A glob as a matcher. Without "/" it matches the file name ("*1921*"); with "/", the path, where
 *  "*" stays inside a folder and "**" crosses them. Plain text with no wildcard matches anywhere in
 *  the name. Case-insensitive, as note names are to a person. */
function globMatcher(pattern) {
  let p = String(pattern || '').trim().replace(/^\/+/, '');
  if (!p) return () => true;
  const byName = !p.includes('/');
  if (!/[*?]/.test(p)) p = `*${p}*`;
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*' && p[i + 1] === '*') { re += '.*'; i++; if (p[i + 1] === '/') { re += '/?'; i++; } }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  const rx = new RegExp(`^${re}$`, 'i');
  return path => rx.test(byName ? path.split('/').pop() : path);
}

/** Notes by name. With no pattern: the folders, and how many notes each holds. */
function list(paths, { pattern = '', limit = 200 } = {}) {
  const all = [...paths].sort();
  if (!String(pattern).trim()) {
    const folders = new Map();
    for (const path of all) {
      const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.';
      folders.set(folder, (folders.get(folder) || 0) + 1);
    }
    return { total: all.length, folders: [...folders].map(([path, notes]) => ({ path, notes })) };
  }
  const match = globMatcher(pattern);
  const found = all.filter(match);
  return { total: found.length, notes: found.slice(0, limit) };
}

/** Every line containing `text` (case-insensitive, spacing ignored), in the notes `path` names —
 *  one note, or a glob — or in all of them. Most matches first; each note with its count, its
 *  revision and its first few matching lines. */
async function grep(paths, resolve, { text, path = '', regex = false, limit = 50, perNote = 5, maxBytes = 3 * 1024 * 1024, root = null, sealed = null } = {}) {
  const needle = folded(String(text || '').trim());
  if (!needle) throw new Error('Give the text to find');
  const all = [...paths];
  const requested = !path ? all : all.includes(path) ? [path] : all.filter(globMatcher(path));
  // Explicit ripgrep file arguments follow symlinks. Check each candidate with
  // the vault's resolver before handing any path to the subprocess.
  const scope = requested.filter(name => { try { resolve(name); return true; } catch { return false; } });
  if (sealed) {
    // A sealed vault: ripgrep cannot read ciphertext, so the notes are decrypted and scanned in a worker.
    const found = await sealedGrep.search(sealed, scope, { text: String(text).trim(), regex, perNote, maxBytes });
    const files = found.files.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path)).slice(0, limit)
      .map(({ content, ...f }) => ({ ...f, revision: hash(content) }));
    return { total: found.files.reduce((n, f) => n + f.count, 0), file_total: found.files.length, files };
  }
  if (root && ripgrep.binary()) {
    // ripgrep: regular expressions that cannot hang, and the whole vault in tens of milliseconds.
    const known = new Set(scope);
    const found = await ripgrep.search({ root, text: String(text).trim(), regex, files: path ? scope : null, perNote,
      maxFilesize: String(maxBytes) });
    const files = found.files.filter(f => known.has(f.path)).sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
    for (const f of files.slice(0, limit)) f.revision = hash(await fs.readFile(resolve(f.path), 'utf8'));
    return { total: files.reduce((n, f) => n + f.count, 0), file_total: files.length, files: files.slice(0, limit) };
  }
  if (regex) throw new Error('Regular expressions need the bundled search tool (npm run fetch-ripgrep)');
  const files = [];
  let total = 0;
  for (const name of scope) {
    let content;
    try {
      const target = resolve(name);
      if ((await fs.stat(target)).size > maxBytes) continue;
      content = await fs.readFile(target, 'utf8');
    } catch { continue; }                                   // vanished or unreadable: not a match
    if (!folded(content).includes(needle)) continue;
    const hits = []; let count = 0;
    content.split('\n').forEach((line, i) => {
      if (!folded(line).includes(needle)) return;
      count++;
      if (hits.length < perNote) hits.push({ line: i + 1, text: line.slice(0, 4000) });
    });
    if (!count) continue;                                   // the text only spans a line break
    total += count;
    files.push({ path: name, count, revision: hash(content), hits });
  }
  files.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
  return { total, file_total: files.length, files: files.slice(0, limit) };
}

module.exports = { globMatcher, list, grep };
