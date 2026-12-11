'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

function runtimeModules() {
  const pkg = require('../package.json');
  // The renderer's libraries (the map, its drawing tools) are `dependencies`; the rest are `devDependencies`.
  const queue = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter(n => !['electron', 'electron-builder'].includes(n) && !n.startsWith('@electron/'));
  const seen = new Set();
  while (queue.length) {
    const name = queue.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    const meta = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8'));
    queue.push(...Object.keys(meta.dependencies || {}));
  }
  return [...seen].sort();
}

function pruneNative(nodeModules, arch, platform = 'darwin') {
  for (const entry of fs.readdirSync(nodeModules, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const full = path.join(nodeModules, entry.name);
    if (entry.name !== 'prebuilds') { pruneNative(full, arch, platform); continue; }
    for (const name of fs.readdirSync(full)) {
      const target = path.join(full, name);
      if (name !== `${platform}-${arch}`) { fs.rmSync(target, { recursive: true, force: true }); continue; }
      for (const file of fs.readdirSync(target))
        if (!file.endsWith('.node')) fs.rmSync(path.join(target, file), { recursive: true, force: true });
    }
  }
}

function verifyLinks(directory, bundle) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      if (!fs.realpathSync(file).startsWith(bundle + path.sep)) throw new Error('Packaged symlink escapes the app: ' + file);
    } else if (entry.isDirectory()) verifyLinks(file, bundle);
  }
}
/** Plugins that are distributed on their own (scripts/package-plugin.js), not inside the installers. */
const OPTIONAL_PLUGINS = ['read-aloud'];
/** fs.cpSync filter for the app's folders: leaves the optional plugins out. */
const shipped = src => !OPTIONAL_PLUGINS.some(id => src.split(path.sep).join('/').includes('/plugins/' + id));

module.exports = { runtimeModules, pruneNative, verifyLinks, OPTIONAL_PLUGINS, shipped };
