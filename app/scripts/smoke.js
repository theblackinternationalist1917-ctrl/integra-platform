#!/usr/bin/env node
'use strict';
/*
 * Launch the real app and fail on anything the renderer complains about.
 *
 *   npm run smoke
 *
 * This exists because of a specific, expensive mistake. An external `<script
 * type="importmap">` is unsupported in this Chromium, so every CodeMirror import failed to
 * resolve and the entire renderer module graph never ran. Nothing looked wrong: the static
 * HTML rendered, the panels and the title bar were all there, and the main-process log —
 * which is what "no errors" was being checked against — was clean, because renderer errors
 * never reach it.
 *
 * The editor had been dead for hours while every check passed. The unit tests could not
 * have caught it either: they run under Node, which resolves bare specifiers from
 * node_modules natively and so never exercises the browser's resolution at all.
 *
 * So this launches the actual binary, pipes the renderer console back, and treats a single
 * error line as a failure. It is the only check here that proves the app *runs*.
 */

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.resolve(__dirname, '..');
const SHOT = path.join(ROOT, 'node_modules', '.cache', 'smoke.png');

/** Noise every Electron launch emits on some machines, and which means nothing. */
const IGNORE = [/GPU|Vulkan|gles|passthrough|ContextResult/i, /Autofill|DevTools/i];

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-render-smoke-'));
const vault = path.join(scratch, 'vault'); fs.mkdirSync(vault);
fs.writeFileSync(path.join(vault, 'Welcome.md'), '# Scratch vault\n\nA safe rendering fixture.\n');
const result = spawnSync(
  path.join(ROOT, 'node_modules', '.bin', 'electron'),
  ['.', '--use-mock-keychain', '--shot', SHOT, '--vault', vault, '--open', 'Welcome.md', '--user-data-dir=' + path.join(scratch, 'profile')],
  { cwd: ROOT, encoding: 'utf8', timeout: 60_000 },
);

fs.rmSync(scratch, { recursive: true, force: true });
const output = `${result.stdout || ''}${result.stderr || ''}`;
const lines = output.split('\n').filter((l) => l.trim() && !IGNORE.some((re) => re.test(l)));

let failures = 0;
const fail = (msg) => {
  console.error(`  ✗ ${msg}`);
  failures += 1;
};

console.log('the renderer loads without errors');
for (const line of lines) {
  if (/\[renderer:(error|warning)\]/.test(line)) fail(line.trim());
  // A module that fails to resolve is the exact failure this script was written for, and
  // it is worth naming explicitly rather than lumping in with any other error.
  if (/Failed to resolve module specifier/.test(line)) {
    fail('a bare import did not resolve — run `npm run importmap`');
  }
  if (/failed to load/i.test(line)) fail(line.trim());
}

console.log('the window renders and the editor mounts');
const probe = lines.find((l) => l.startsWith('probe '));
if (!probe) {
  fail('the window never reported its geometry — it may not have opened at all');
} else {
  const geometry = JSON.parse(probe.slice('probe '.length));
  // `platformAttr` is set by the first statements of app.js. Unset means the module graph
  // never ran, which is precisely how the import-map failure presented.
  if (geometry.platformAttr === '(unset)') {
    fail('app.js never ran — the static HTML is rendering with nothing wired');
  }
  if (!geometry.editorMounted) fail('CodeMirror did not mount');
  if (geometry.platformAttr === 'darwin') {
    // Two things, because the first stopped being checkable once the toggle moved out of
    // the bar. The inset is what reserves the space; a control's position is what proves
    // nothing has been dropped into it since.
    if (parseInt(geometry.titlebarInset, 10) < 90) {
      fail(`--titlebar-inset is ${geometry.titlebarInset}, too small for the window buttons`);
    }
    if (geometry.firstControlLeft !== null && geometry.firstControlLeft < 90) {
      fail(
        `title-bar control "${geometry.firstControl}" sits at ${geometry.firstControlLeft}px, ` +
          'under the window buttons',
      );
    }
  }
}

if (result.status !== 0 && failures === 0) {
  fail(`electron exited ${result.status}`);
}

console.log('');
if (failures) {
  console.error(`${failures} smoke check${failures === 1 ? '' : 's'} failed.`);
  process.exit(1);
}
console.log('Smoke test passed.');
