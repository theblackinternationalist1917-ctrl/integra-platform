'use strict';
/*
 * The bundled ripgrep, run for the assistant's grep. Its regex engine runs in linear time, so no
 * pattern — however a model writes it — can hang the app; and it searches a vault of 1,200 notes
 * in tens of milliseconds. Arguments go straight to the process (no shell), files are named or
 * globbed inside the vault root only, and a search that runs too long is stopped.
 *
 * ripgrep prints one JSON event per line (`--json`); we keep only the "match" events.
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function binary() {
  const rg = process.platform === 'win32' ? 'rg.exe' : 'rg';
  const vendored = path.join(__dirname, '..', '..', 'vendor', 'ripgrep',
    ...(process.platform === 'linux' ? ['linux-x64'] : []), rg);
  const packaged = process.resourcesPath && path.join(process.resourcesPath, 'ripgrep', rg);
  const candidates = [process.env.INTEGRA_RG, packaged, vendored];
  return candidates.find(file => file && fs.existsSync(file)) || null;
}

/** Plain text as a pattern that ignores spacing: "surplus  value" finds "surplus value". */
function spacing(text) {
  const words = text.trim().split(/\s+/);
  const escaped = words.map(word => word.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&'));
  return escaped.join('\\s+');
}

function argumentsFor({ text, regex, files, maxPerFile, maxFilesize }) {
  const args = ['--json', '--ignore-case', '--no-config', '--no-ignore', '--hidden',
    '--max-count', String(maxPerFile), '--max-filesize', maxFilesize, '--max-columns', '0',
    '--regexp', regex ? text : spacing(text),
    // Vault paths are `/`-separated everywhere; ripgrep would print `.\\notes\\a.md` on Windows.
    ...(process.platform === 'win32' ? ['--path-separator', '/'] : [])];
  // Filters are options, so they come before `--`; after it, everything is a file name.
  if (files) args.push('--', ...files);
  else args.push('--glob', '*.md', '--glob', '!.*', '--glob', '!**/.*/**', '--', '.');
  return args;
}

/*
 * ripgrep reports where a match starts as a byte offset into the UTF-8 line, but JavaScript
 * strings are indexed in UTF-16 units, so "é" is 2 bytes yet 1 unit. Decoding the bytes before
 * the match and taking that string's length gives the offset the engine expects. ripgrep only
 * reports offsets on character boundaries, so the prefix never ends mid-character.
 */
function characterOffset(lineText, byteOffset) {
  const prefix = Buffer.from(lineText, 'utf8').subarray(0, byteOffset);
  return prefix.toString('utf8').length;
}

/** Adds one ripgrep "match" event to `byPath`. */
function record(byPath, event, perNote) {
  // --path-separator covers the paths given, not the ones found walking `.` on Windows: normalise both.
  const raw = event.data.path.text || '';
  const name = (process.platform === 'win32' ? raw.replace(/\\/g, '/') : raw).replace(/^\.\//, '');
  if (!byPath.has(name)) byPath.set(name, { path: name, count: 0, hits: [] });
  const entry = byPath.get(name);
  entry.count++;
  if (entry.hits.length >= perNote) return;

  const lineText = (event.data.lines.text || '').replace(/\r?\n$/, '');
  const byteOffset = event.data.submatches?.[0]?.start ?? 0;
  entry.hits.push({
    line: event.data.line_number,
    text: lineText.slice(0, 4000),
    at: characterOffset(lineText, byteOffset),
  });
}

/** Matching lines in `files` (relative to `root`), or in every note when `files` is null.
 *  → { total, files: [{ path, count, hits: [{ line, text, at }] }] } — `at` is the match's
 *  character offset in the line. Throws on a bad pattern, with ripgrep's own message. */
function search({ root, text, regex = false, files = null, perNote = 5, maxPerFile = 1000, maxFilesize = '3M', timeoutMs = 10000 }) {
  const rg = binary();
  if (!rg) return Promise.reject(new Error('The bundled search tool is missing; run npm run fetch-ripgrep'));
  if (files && !files.length) return Promise.resolve({ total: 0, files: [] });

  const args = argumentsFor({ text, regex, files, maxPerFile, maxFilesize });
  return new Promise((resolve, reject) => {
    const child = spawn(rg, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    // Decode as text in the stream, not per chunk: a character whose bytes are split
    // across two chunks would otherwise become two replacement characters.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    const byPath = new Map();
    let pending = '';
    let errors = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('The search took too long; narrow the text or the notes'));
    }, timeoutMs);

    child.stdout.on('data', chunk => {
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop();                    // the last piece may be an unfinished line
      for (const line of lines) {
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event.type === 'match') record(byPath, event, perNote);
      }
    });
    child.stderr.on('data', chunk => { errors += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      // Exit code 2 is an error (a bad pattern, usually); with matches it is only an unreadable file.
      if (code === 2 && !byPath.size) {
        const message = errors.trim().split('\n').slice(-3).join(' ');
        return reject(new Error(message || 'The search failed'));
      }
      const found = [...byPath.values()];
      resolve({ total: found.reduce((n, f) => n + f.count, 0), files: found });
    });
  });
}

module.exports = { binary, search, spacing };
