#!/usr/bin/env node
'use strict';
/*
 * The structural rules, checked rather than remembered.
 *
 * The app this project replaces reached 9,173 lines in a single file because nothing ever
 * said stop. This is what says stop. Run it with `npm run check`.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const LINE_CEILING = 400;
const PUBLISHED = require('./courseLibraries').publishedCourseLibraries(ROOT);
// The separately versioned Python engine has its own pytest checks.
const SKIP = new Set(['node_modules', '.git', 'assets', 'dist', 'engine', 'workspace.generated', 'generated', 'Pods']);

let failures = 0;
const fail = (msg) => {
  console.error(`  ✗ ${msg}`);
  failures += 1;
};

function sources(dir = ROOT, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sources(full, out);
    else if (/\.(js|css|html)$/.test(entry.name)) out.push(full);
  }
  return out;
}

// --- 1. no god file -----------------------------------------------------------------------
console.log('no file over the line ceiling');
// Third-party code under src/renderer/vendor is copied as published, not written here.
for (const file of sources().filter((f) => !f.includes(`${path.sep}vendor${path.sep}`))) {
  const lines = fs.readFileSync(file, 'utf8').split('\n').length;
  const rel = path.relative(ROOT, file);
  if (lines > LINE_CEILING) {
    fail(`${rel} is ${lines} lines, over the ${LINE_CEILING} ceiling — split it before the next feature`);
  }
}

// --- 2. no shortcut advertised but unbound -------------------------------------------------
// The old app labelled Ctrl+B, Ctrl+I and two others in its menus and never bound any of
// them. A key that does nothing reads as a broken app, so the claim and the binding are
// checked against each other here.
console.log('every advertised shortcut is bound');
{
  const keysSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/js/keys.js'), 'utf8');
  const bound = new Set([...keysSrc.matchAll(/:\s*'([a-z0-9+,=\-]+)',/g)].map((m) => m[1]));

  const html = fs.readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8');
  for (const [, label] of html.matchAll(/title="[^"]*?—\s*([A-Za-z0-9+]+(?:\+[A-Za-z0-9]+)*)"/g)) {
    const combo = label.toLowerCase().replace(/\bcmd\b/, 'ctrl');
    if (!bound.has(combo)) fail(`index.html advertises ${label}, which nothing binds`);
  }
}

// --- 3. the renderer never gets Node --------------------------------------------------------
console.log('the renderer has no Node access');
for (const file of sources(path.join(ROOT, 'src/renderer')).filter(file => !PUBLISHED.has(file))) {
  const src = fs.readFileSync(file, 'utf8');
  if (/\brequire\s*\(/.test(src) || /\bprocess\.\w/.test(src)) {
    fail(`${path.relative(ROOT, file)} reaches for Node — the renderer only has window.integra`);
  }
}

// --- 4. no innerHTML anywhere in the renderer ------------------------------------------------
// Note names, note bodies and model output all pass through this UI. None of them are
// trusted. Published libraries are checked against their pinned hashes; our adapters constrain inputs.
console.log('no innerHTML in the renderer');
for (const file of sources(path.join(ROOT, 'src/renderer')).filter(file => !PUBLISHED.has(file))) {
  const src = fs.readFileSync(file, 'utf8');
  if (/\.innerHTML\s*=/.test(src) || /insertAdjacentHTML/.test(src)) {
    fail(`${path.relative(ROOT, file)} writes HTML directly — build nodes and set textContent`);
  }
}

// --- 5. every bundled font ships its licence --------------------------------------------------
console.log('every bundled font has a licence beside it');
{
  const fontsDir = path.join(ROOT, 'assets/fonts');
  if (fs.existsSync(fontsDir)) {
    for (const entry of fs.readdirSync(fontsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(fontsDir, entry.name);
      const files = fs.readdirSync(dir);
      if (!files.some((f) => /^(LICENSE|OFL)/i.test(f))) {
        fail(`assets/fonts/${entry.name} has no licence file — it must not ship`);
      }
    }
  }
}

// --- 6. every declared action is wired, or named as a stub -------------------------------------
// A key the keymap declares but never wires reads as a broken app (the old app's Ctrl+B).
// Actions that are planned but not built must be *named here* rather than silently dead —
// and once wired, removed from the stub list, which this also refuses.
console.log('every declared action is wired (or an explicit stub)');
{
  const keysSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/js/keys.js'), 'utf8');
  const declared = new Set([...keysSrc.matchAll(/\bid:\s*'([a-zA-Z]+)'/g)].map((m) => m[1]));

  const appSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/js/app.js'), 'utf8');
  const wired = new Set([...appSrc.matchAll(/\.on\('([a-zA-Z]+)'/g)].map((m) => m[1]));

  // Every action a menu or a shortcut list advertises must be bound; the old app named four
  // keys it never wired. An action that is deliberately unbuilt goes in STUBS until it is.
  const STUBS = new Set([]);

  const unwired = [...declared].filter((id) => !wired.has(id) && !STUBS.has(id));
  const wiredButStubbed = [...wired].filter((id) => STUBS.has(id));
  const undeclared = [...wired].filter((id) => !declared.has(id));

  if (unwired.length) fail(`declared but neither wired nor stubbed: ${unwired.join(', ')}`);
  if (wiredButStubbed.length) fail(`wired but still listed as a stub: ${wiredButStubbed.join(', ')}`);
  if (undeclared.length) fail(`wired to a handler but not declared in ACTIONS: ${undeclared.join(', ')}`);
}

// --- 7. every import-map path exists, and the inlined map is the generated one ----------------
// A mapped file that is not on disk fails silently at runtime: the module graph never
// loads and every symptom presents as a CSS bug. `npm run importmap` writes the map and
// its inlined copies together; a hand edit to either, or a package update that moved a
// file, is caught here instead.
console.log('every import-map path exists');
{
  const mapFile = path.join(ROOT, 'src/renderer/vendor/importmap.json');
  const { imports } = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
  for (const [name, rel] of Object.entries(imports)) {
    if (!fs.existsSync(path.join(ROOT, 'src/renderer', rel))) fail(`import map: ${name} -> ${rel} does not exist`);
  }
  const inline = JSON.stringify({ imports });
  for (const page of ['index.html', 'print.html', 'networks.html']) {
    const html = fs.readFileSync(path.join(ROOT, 'src/renderer', page), 'utf8');
    if (!html.includes(inline)) fail(`${page}'s inlined import map differs from importmap.json — run npm run importmap`);
  }
}

// --- 8. no invisible or direction-changing characters in source ------------------------------
// They make code read differently from how it runs ("Trojan Source"). Where a pattern needs
// them (stripping them from names), write them as \u escapes.
console.log('no invisible or bidi characters in source');
for (const file of [...sources(path.join(ROOT, 'src')), ...sources(path.join(ROOT, 'scripts')), ...sources(path.join(ROOT, 'test'))]) {
  if (PUBLISHED.has(file)) continue;
  if (/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(fs.readFileSync(file, 'utf8'))) {
    fail(`${path.relative(ROOT, file)} contains an invisible or direction-changing character — write it as a \\u escape`);
  }
}

// --- 9. vault content is reached through Vault, so a sealed vault works --------------------------
// A ratchet (scripts/seamGuard.js): new direct-fs modules fail, and fixed ones leave the baseline.
console.log('vault files are reached through the storage seam');
{
  const { added, stale } = require('./seamGuard').seam(ROOT);
  for (const f of added) fail(`${f} reads the vault folder with fs — use vault.readBytes/writeBytes/exists/copy (vaultIo.js)`);
  for (const f of stale) fail(`${f} no longer touches the vault with fs — remove it from scripts/seamBaseline.json`);
}

console.log('');
if (failures) {
  console.error(`${failures} check${failures === 1 ? '' : 's'} failed.`);
  process.exit(1);
}
console.log('All checks passed.');
