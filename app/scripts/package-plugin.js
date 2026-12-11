#!/usr/bin/env node
'use strict';
/*
 * Package an optional plugin (one that is not inside the installers, see OPTIONAL_PLUGINS in
 * package-common.js) so it can be handed to someone and installed in a double-click.
 *
 *   node scripts/package-plugin.js <plugin-id> <output-dir>
 *
 * Writes <output-dir>/<Name> <version>/ (the plugin folder, "Install <Name>.command", READ ME.txt) and
 * <output-dir>/<Name> <version>.zip. The installer copies the folder into the app's plugins folder
 * (`~/Library/Application Support/<app>/plugins`) for Integra and Integra Lite, whichever are installed.
 * Read aloud needs its runtime built first: `node plugins/read-aloud/build-runtime.js darwin all`.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parse } = require('../src/main/plugins/manifest');

const root = path.resolve(__dirname, '..');
const [id, outArg] = process.argv.slice(2);
if (!id || !outArg) { console.error('Usage: node scripts/package-plugin.js <plugin-id> <output-dir>'); process.exit(2); }
const source = path.join(root, 'plugins', id);
const manifest = parse(fs.readFileSync(path.join(source, 'plugin.json'), 'utf8'), id);
if (fs.existsSync(path.join(source, 'runtime')) && !fs.existsSync(path.join(source, 'runtime/bin/worker.cjs')))
  throw new Error(`${manifest.name} has no built runtime: node plugins/${id}/build-runtime.js darwin all`);

const label = `${manifest.name} ${manifest.version}`;
const out = path.resolve(outArg), stage = path.join(out, label), zip = path.join(out, `${label}.zip`);
if (fs.existsSync(stage) || fs.existsSync(zip)) throw new Error(`${label} already exists in ${out}`);
fs.mkdirSync(stage, { recursive: true });
// Build scripts and dotfiles are for developers; everything else is the plugin.
fs.cpSync(source, path.join(stage, id), { recursive: true, verbatimSymlinks: true,
  filter: file => !/^(\.|build-)/.test(path.basename(file)) });

const installer = path.join(stage, `Install ${manifest.name}.command`);
fs.writeFileSync(installer, `#!/bin/bash
# Installs ${manifest.name} into Integra and Integra Lite (whichever are on this Mac).
cd "$(dirname "$0")" || exit 1
found=0
for app in "Integra" "Integra Lite"; do
  base="$HOME/Library/Application Support/$app"
  [ -d "$base" ] || continue
  mkdir -p "$base/plugins" && rm -rf "$base/plugins/${id}" && ditto --noqtn "${id}" "$base/plugins/${id}" || { echo "Could not install into $app."; exit 1; }
  xattr -dr com.apple.quarantine "$base/plugins/${id}" 2>/dev/null
  echo "Installed ${manifest.name} in $app."
  found=1
done
if [ "$found" = 0 ]; then echo "Integra is not set up on this Mac yet. Open Integra once, then run this again."; exit 1; fi
echo "Quit and reopen Integra, then switch it on in Settings > Plugins."
`, { mode: 0o755 });
fs.writeFileSync(path.join(stage, 'READ ME.txt'), `${label}

${manifest.description}

Install (macOS, Integra 0.1.15 or later, Integra Lite 0.2.0 or later):
1. Double-click "Install ${manifest.name}.command". If macOS refuses because it is from an unidentified developer,
   Control-click the file, choose Open, then Open again.
2. Quit and reopen Integra. Settings > Plugins lists ${manifest.name}; it is on by default.

By hand: copy the "${id}" folder into ~/Library/Application Support/Integra/plugins/ (and/or Integra Lite/plugins/).
To remove it, delete that folder.

This package is for macOS, Apple silicon and Intel. Permissions it asks for: ${manifest.permissions.join(', ') || 'none'}.
`);
execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', stage, zip]);
const mb = f => (fs.statSync(f).size / 1048576).toFixed(0);
console.log(`${label}\n  folder: ${stage}\n  zip:    ${zip} (${mb(zip)} MB)`);
