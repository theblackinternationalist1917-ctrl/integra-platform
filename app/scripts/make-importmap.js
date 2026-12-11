'use strict';
/*
 * Writes `src/renderer/vendor/importmap.json`.
 *
 *   npm run importmap
 *
 * CodeMirror ships as ES modules that import each other by bare name — `@codemirror/view`
 * imports `@codemirror/state` and so on. A browser cannot resolve those on its own, and
 * the usual answer is a bundler. A bundler is a build step, and a build step is a thing
 * that can fail for someone who does not write code, so this project resolves them with an
 * import map instead: no bundling, no generated bundle to keep in sync, and the files the
 * browser loads are the ones npm installed.
 *
 * The map is generated rather than hand-written so it cannot drift from what is actually
 * on disk, and `npm run check` verifies every path in it still exists — which turns a
 * silent "module not found" at runtime into a loud failure before launch.
 */

const fs = require('node:fs');
const path = require('node:path');

const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'src', 'renderer', 'vendor', 'importmap.json');
/** Every page that loads the editor's modules: the app, and the page a note is printed from. */
const PAGES = ['index.html', 'print.html', 'networks.html'].map((name) => path.join(ROOT, 'src', 'renderer', name));

/*
 * The map is written *inline* into index.html, and the CSP carries its sha256.
 *
 * An external `<script type="importmap" src>` is the tidier form and was tried first: this
 * Chromium does not support it, and the failure is silent in the worst way — the module
 * graph never loads, the static HTML renders looking perfectly healthy, and every symptom
 * presents as a CSS bug. So the map is inlined, and rather than weakening the policy with
 * `'unsafe-inline'`, the exact script is hashed and that hash goes in the CSP. Both the
 * script and the hash are written here in one pass, so they cannot disagree.
 */
const BEGIN = '<!-- importmap:begin -->';
const END = '<!-- importmap:end -->';

/** Everything the editor imports, plus everything those import, transitively. */
const SEEDS = [
  '@openuidev/lang-core',
  '@codemirror/state',
  '@codemirror/view',
  '@codemirror/commands',
  '@codemirror/language',
  '@codemirror/lang-markdown',
  '@codemirror/search',
  '@replit/codemirror-vim',
  'katex',
  'turndown',
  // Shared vaults (collab*.js): the live document, its CodeMirror binding, and presence.
  'yjs',
  'y-codemirror.next',
  'y-protocols/awareness',
  // The Word reader (docxReader.js) draws pages with docx-preview, loaded the first time a .docx opens.
  'docx-preview',
  // The spreadsheet reads and edits sheet XML with htmlparser2's streaming parser (xmlScan.js).
  'htmlparser2',
  // The atlas (plan 02): the map, and its drawing tools.
  'maplibre-gl',
  'terra-draw',
  'terra-draw-maplibre-gl-adapter',
];

/*
 * Specifiers answered by the app's own module instead of node_modules. docx-preview imports
 * `jszip`, which ships no ES module; docxZip.js gives it the little of JSZip it uses, on fflate.
 */
const OVERRIDES = { jszip: path.join(ROOT, 'src', 'renderer', 'js', 'docxZip.js') };

/*
 * Every `from '…'`, `import '…'` and `import('…')`. A specifier has no whitespace, comma or
 * colon in it; without those exclusions the pattern also matches prose inside comments,
 * which produced three phantom packages. A phantom that survives (a comment quoting an
 * import) only warns: it is never mapped, and the check script fails on any real miss.
 */
const SPEC = /(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"\s,:]+)['"]/g;

/** Export conditions, in a browser's order of preference. */
const CONDITIONS = ['browser', 'module', 'import', 'default'];

/** The file an `exports` value names under the browser's conditions, or null. */
function pick(target) {
  if (typeof target === 'string') return target;
  if (!target || typeof target !== 'object') return null;
  for (const condition of CONDITIONS) {
    if (condition in target) {
      const found = pick(target[condition]);
      if (found) return found;
    }
  }
  return null;
}

/** `@scope/name/sub` → { name: '@scope/name', sub: './sub' }; `name` → sub '.'. */
function split(spec) {
  const parts = spec.split('/');
  const n = spec.startsWith('@') ? 2 : 1;
  const rest = parts.slice(n).join('/');
  return { name: parts.slice(0, n).join('/'), sub: rest ? `./${rest}` : '.' };
}

/** The ESM file a bare specifier resolves to, preferring `exports`, then `module`/`main`. */
function entryOf(spec) {
  const { name, sub } = split(spec);
  const dir = path.join(ROOT, 'node_modules', name);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const exp = pkg.exports;
  let file = null;
  if (exp && (typeof exp === 'string' || '.' in exp || sub !== '.')) {
    file = pick(typeof exp === 'string' ? (sub === '.' ? exp : null) : exp[sub]);
    if (!file && sub === '.' && typeof exp === 'object' && !('.' in exp)) file = pick(exp);
  } else if (exp && sub === '.') {
    file = pick(exp);
  }
  if (!file && sub === '.') file = pkg.module || pkg.main || 'index.js';
  if (!file) throw new Error(`${spec} is not exported by ${name}`);
  // A package that ships a separate browser build names it in `browser`: turndown's Node
  // entry pulls in a DOM emulator the renderer does not need, since it has a real DOM.
  const browser = typeof pkg.browser === 'object' && pkg.browser[`./${file.replace(/^\.\//, '')}`];
  return path.join(dir, browser || file);
}

/**
 * Walk the module graph from each seed. Relative imports are followed (the browser resolves
 * them itself, but the files they reach can import bare names that need a mapping); bare
 * specifiers are mapped by their full name, sub-path included — `lib0/observable` is its
 * own entry, because a trailing-slash prefix cannot add the `.js` these specifiers omit.
 */
function walk(seeds) {
  const mapped = new Map();
  const seen = new Set();
  const queue = [];
  const bare = (spec, from) => {
    if (mapped.has(spec)) return;
    try {
      const file = OVERRIDES[spec] || entryOf(spec);
      mapped.set(spec, file);
      queue.push(file);
    } catch {
      console.warn(`  ! ${from ? path.relative(ROOT, from) : 'seed'} imports ${spec}, which does not resolve`);
    }
  };
  for (const seed of seeds) bare(seed, null);
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    let src;
    try { src = fs.readFileSync(file, 'utf8'); } catch { console.warn(`  ! missing ${path.relative(ROOT, file)}`); continue; }
    for (const [, spec] of src.matchAll(SPEC)) {
      if (spec.startsWith('.') || spec.startsWith('/')) {
        if (spec.startsWith('.')) queue.push(path.resolve(path.dirname(file), spec));
      } else {
        bare(spec, file);
      }
    }
  }
  return mapped;
}

const found = walk(SEEDS);

const imports = {};
for (const [name, entry] of [...found].sort(([a], [b]) => a.localeCompare(b))) {
  // Relative to the renderer, which is what the document that loads the map resolves against.
  const rel = path.relative(path.join(ROOT, 'src', 'renderer'), entry).split(path.sep).join('/');
  // An address must start with ./ or ../ to be a path; `js/x.js` would read as another bare name.
  imports[name] = rel.startsWith('.') ? rel : `./${rel}`;
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ imports }, null, 2) + '\n');

// The inline script, and its hash. The body must match byte for byte between what the CSP
// hashes and what the browser parses, so it is built once and used twice.
const body = `\n      ${JSON.stringify({ imports })}\n    `;
const hash = crypto.createHash('sha256').update(body, 'utf8').digest('base64');
const tag = `${BEGIN}\n    <script type="importmap">${body}</script>\n    ${END}`;

for (const page of PAGES) {
  let html = fs.readFileSync(page, 'utf8');
  if (!html.includes(BEGIN)) {
    throw new Error(`${path.basename(page)} has no ${BEGIN} marker for the import map`);
  }
  html = html.replace(new RegExp(`${BEGIN}[\\s\\S]*?${END}`), tag);
  // Keep any other sources the page names (integra-plugin: on the main window); only the hash is regenerated.
  html = html.replace(/script-src 'self'([^;]*)/, (_m, rest) => `script-src 'self'${rest.replace(/\s*'sha256-[^']*'/g, '').trimEnd()} 'sha256-${hash}'`);
  fs.writeFileSync(page, html);
}

console.log(`  ${Object.keys(imports).length} specifiers mapped -> ${path.relative(ROOT, OUT)}`);
console.log(`  inlined into ${PAGES.map((p) => path.basename(p)).join(' and ')}, CSP hash sha256-${hash.slice(0, 16)}…`);
