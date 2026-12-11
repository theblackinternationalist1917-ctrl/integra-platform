#!/usr/bin/env node
'use strict';
/*
 * Puts the brand's transparent mark on the app as a *custom* icon, so the system stops
 * drawing its own plate behind it when Integra is not running.
 *
 *   node scripts/dock-icon.js "~/Applications/Integra.app"           apply the mark
 *   node scripts/dock-icon.js "~/Applications/Integra.app" --clear   remove it
 *   node scripts/dock-icon.js "~/Applications/Integra.app" --check   measure only
 *
 * Why this is needed
 * ------------------
 * macOS 26 draws an app's *own* icon inside a squircle of its own when the art is not
 * already a filled squircle: the mark is scaled to about two thirds and set on a dark
 * plate. Measured on 26.5.2 — the installed bundle's `electron.icns` decodes to the bare
 * transparent mark (`iconutil -c iconset`), yet `NSWorkspace.iconForFile` on that bundle
 * returns a **plated** icon: the plate is the system's, not an asset in this repo. So the
 * Dock shows the plate for Integra exactly when Integra is not running; while it runs,
 * `app.dock.setIcon` (src/main/main.js) puts the mark in the tile itself, and a tile image
 * set at runtime is drawn as-is.
 *
 * A custom icon — the one Finder's Get Info writes when you drag an .icns onto the icon —
 * is exempt from that treatment, so the Dock and Finder show the bare mark in every state.
 * Verified here: after applying it, `--check` reports the bare mark instead of the plate.
 *
 * The cost, measured
 * ------------------
 * The custom icon is stored as a root-level `Icon\r` carrying a resource fork, plus Finder
 * information on the bundle, and `codesign --verify --deep --strict` then fails with
 * "resource fork, Finder information, or similar detritus not allowed". This is for the
 * copy you run, never for a signed or notarized artifact, and a reinstall takes it with it.
 * `--clear` removes the lot and the bundle verifies again.
 *
 * No native helper: `osascript` drives AppKit directly, and it ships with macOS.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const BRAND = path.resolve(__dirname, '..', 'assets', 'brand', 'icon.icns');

/** Runs a JXA payload and returns its last expression, trimmed. */
function jxa(source, args) {
  return execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', source, ...args], {
    encoding: 'utf8',
  }).trim();
}

const APPLY = `
ObjC.import('AppKit');
function run(argv) {
  var ws = $.NSWorkspace.sharedWorkspace;
  if (argv[1] === 'clear') { ws.setIconForFileOptions($(), argv[0], 0); return 'cleared'; }
  var img = $.NSImage.alloc.initWithContentsOfFile(argv[1]);
  if (!img || img.isNil()) throw new Error('cannot read ' + argv[1]);
  ws.setIconForFileOptions(img, argv[0], 0);
  return 'set';
}`;

/* What the system hands out for the bundle, sampled: a jailed icon is a plated one and so
   covers most of its canvas with opaque pixels, where the bare mark covers a few percent.
   Measured on 26.5.2: 62% plated against 13% for the mark. This is the same icon the Dock
   draws for an app that is not running. */
const CHECK = `
ObjC.import('AppKit');
function run(argv) {
  var img = $.NSWorkspace.sharedWorkspace.iconForFile(argv[0]);
  var cg = img.CGImageForProposedRectContextHints($(), $(), $());
  if (!cg) return '-1';
  var rep = $.NSBitmapImageRep.alloc.initWithCGImage(cg);
  var w = rep.pixelsWide, h = rep.pixelsHigh, opaque = 0;
  for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
    if (rep.colorAtXY(x, y).alphaComponent > 0.5) opaque++;
  }
  return String(Math.round((100 * opaque) / (w * h)));
}`;

/** A plated (system-wrapped) icon; the bare mark measures well under this. */
const PLATED_PERCENT = 35;

function check(app) {
  const percent = Number(jxa(CHECK, [app]));
  if (percent < 0) {
    console.log(`${path.basename(app)}: no icon came back for this bundle`);
    return false;
  }
  const plated = percent >= PLATED_PERCENT;
  console.log(
    `${path.basename(app)}: ${percent}% of the icon the system hands out is opaque — ` +
      (plated ? 'the system plate (Integra shows this when it is not running)' : 'the bare mark'),
  );
  return !plated;
}

function main() {
  const argv = process.argv.slice(2);
  const clear = argv.includes('--clear');
  const onlyCheck = argv.includes('--check');
  const app = argv.filter((a) => !a.startsWith('--')).map((a) => path.resolve(a))[0];

  if (!app) {
    console.error('usage: node scripts/dock-icon.js <path/to/Integra.app> [--clear] [--check]');
    process.exit(2);
  }
  if (process.platform !== 'darwin') {
    console.error('the squircle treatment this works around is macOS 26 only — nothing to do');
    process.exit(0);
  }
  if (!fs.existsSync(app)) {
    console.error(`no such app: ${app}`);
    process.exit(2);
  }
  if (onlyCheck) process.exit(check(app) ? 0 : 1);

  if (!clear && !fs.existsSync(BRAND)) {
    console.error(`no mark at ${path.relative(process.cwd(), BRAND)} — run \`npm run brand\` first`);
    process.exit(2);
  }

  const action = jxa(APPLY, [app, clear ? 'clear' : BRAND]);
  console.log(`${action === 'cleared' ? 'cleared the custom icon on' : 'set the brand mark on'} ${app}`);
  console.log(`  (mark: ${path.relative(process.cwd(), BRAND)})`);
  check(app);
  if (!clear) {
    console.log(
      '  note: the bundle no longer passes `codesign --verify --deep --strict`, and a reinstall\n' +
        '  takes the custom icon with it — run this again after installing a new build.',
    );
  }
}

main();
