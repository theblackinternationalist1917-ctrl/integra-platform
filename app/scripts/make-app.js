#!/usr/bin/env node
'use strict';
/*
 * Installs Integra into ~/Applications, so it opens from Launchpad and the Dock.
 *
 *   npm run app
 *
 * It does NOT build or bundle anything. Electron's own `Electron.app` is copied, rebranded,
 * and its `Contents/Resources/app` is made a **symlink back to this project** — so launching
 * it runs the working tree as it stands right now. Edit a file, relaunch, see the change.
 * There is no build step to forget and no packaged copy to go stale.
 *
 * The alternative, a small shell script in a bundle that execs the dev binary, is simpler
 * and was rejected: the process it starts is Electron's, so the Dock icon and the menu bar
 * would both say Electron. Copying the bundle means the icon, the name and the identifier
 * are ours, because they are read from the Info.plist of the thing actually running.
 *
 * Re-run it after `npm install` changes Electron's version — the copied binary is a copy,
 * and only the source behind the symlink stays live.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = path.join(ROOT, 'node_modules', 'electron', 'dist', 'Electron.app');
const DEST = path.join(os.homedir(), 'Applications', 'Integra.app');
const ICON = path.join(ROOT, 'assets', 'brand', 'icon.icns');

/** Written into the bundle so a later run knows it is replacing its own work. */
const MARKER = 'Contents/Resources/.integra-dev-bundle';
const BUNDLE_ID = 'com.integra.gui';

const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'pipe', encoding: 'utf8' });

function fail(message, hint) {
  console.error(`  ✗ ${message}`);
  if (hint) console.error(`    ${hint}`);
  process.exit(1);
}

if (process.platform !== 'darwin') {
  fail('this installer is macOS-only', 'On Linux or Windows, run `npm start` instead.');
}
if (!fs.existsSync(SOURCE)) {
  fail('Electron is not installed', 'Run `npm install` first.');
}
if (!fs.existsSync(ICON)) {
  fail('no icon at assets/brand/icon.icns', 'Run `npm run brand`, then iconutil — see its output.');
}

// Never delete something we did not create. An app called Integra that we did not put there
// is someone else's, and replacing it silently is not ours to do.
if (fs.existsSync(DEST) && !fs.existsSync(path.join(DEST, MARKER))) {
  fail(
    `${DEST} already exists and was not created by this script`,
    'Move or remove it yourself, then run this again.',
  );
}

console.log('  copying Electron.app');
fs.rmSync(DEST, { recursive: true, force: true });
fs.mkdirSync(path.dirname(DEST), { recursive: true });
// `ditto` rather than `cp -R`: it preserves symlinks, permissions and extended attributes,
// and the framework inside is full of symlinks that a naive copy turns into duplicates.
run('/usr/bin/ditto', [SOURCE, DEST]);

console.log('  pointing it at this project');
const resources = path.join(DEST, 'Contents', 'Resources');
// The stock bundle ships a placeholder app; ours replaces it.
fs.rmSync(path.join(resources, 'default_app.asar'), { force: true });
fs.symlinkSync(ROOT, path.join(resources, 'app'));
fs.writeFileSync(
  path.join(DEST, MARKER),
  `Created by ${path.relative(ROOT, __filename)} on ${new Date().toISOString()}.\n` +
    `Contents/Resources/app is a symlink to ${ROOT}, so this bundle always runs the\n` +
    'working tree. Delete this file only if you also delete the bundle.\n',
);

console.log('  rebranding');
fs.copyFileSync(ICON, path.join(resources, 'integra.icns'));
const macos = path.join(DEST, 'Contents', 'MacOS');
fs.renameSync(path.join(macos, 'Electron'), path.join(macos, 'Integra'));

const { version } = require(path.join(ROOT, 'package.json'));
const plist = path.join(DEST, 'Contents', 'Info.plist');
const set = (key, value) =>
  run('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, plist]);
set('CFBundleExecutable', 'Integra');
set('CFBundleName', 'Integra');
set('CFBundleDisplayName', 'Integra');
set('CFBundleIdentifier', BUNDLE_ID);
set('CFBundleIconFile', 'integra');
set('CFBundleShortVersionString', version);
set('CFBundleVersion', version);
require('./planDocument').declarePlanDocument(plist);
require('./urlScheme').declareUrlScheme(plist);
require('./callPermissions').declareCallPermissions(plist);

/*
 * Editing the bundle breaks Apple's signature, and on Apple Silicon an unsigned or
 * mis-signed bundle will not launch at all — it reports the app as damaged, which is a
 * confusing thing to be told about an app you just made. Ad-hoc signing (`-`) fixes it
 * locally; it claims no identity and is not distributable, which is right for this.
 */
console.log('  signing');
try {
  run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', DEST]);
} catch (error) {
  fail(
    'ad-hoc signing failed, and the app will probably refuse to launch',
    String(error.stderr || error.message).trim(),
  );
}

console.log(`\n  Integra is in ~/Applications. It runs this folder, live:`);
console.log(`    ${ROOT}\n`);
console.log('  Edit a file, relaunch, and the change is there — there is no build step.');
console.log('  Re-run `npm run app` after `npm install` changes Electron itself.');
