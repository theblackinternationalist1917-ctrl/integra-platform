#!/usr/bin/env node
'use strict';
// Validate local release assets before any upload. Never publishes or reads credentials.
const fs = require('node:fs'), path = require('node:path');
const yaml = require('js-yaml');
const { sha512 } = require('./updateInfo');
const FEED = require('../src/main/releaseFeed');
const EXPECTED = {
  mac: ['latest-mac.yml', /-apple-silicon\.dmg$/, /-intel\.dmg$/],
  linux: ['latest-linux.yml', /-linux-x64\.AppImage$/],
  windows: ['latest.yml', /\.exe$/],
};
function validate(dir, version, platforms = Object.keys(EXPECTED)) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('A stable release needs a numeric major.minor.patch version');
  if (!platforms.length || new Set(platforms).size !== platforms.length || platforms.some(p => !EXPECTED[p])) throw new Error('Unknown or duplicate platform');
  const root = fs.realpathSync(dir), assets = new Map();
  function asset(name, expected = null) {
    if (typeof name !== 'string' || !name || name !== path.basename(name) || /[\\/:]/.test(name) || name.startsWith('.')) throw new Error('Asset must be a plain filename');
    const file = path.join(root, name);
    if (fs.lstatSync(file).isSymbolicLink() || fs.realpathSync(file) !== file) throw new Error('Release assets must be ordinary files');
    const stat = fs.statSync(file);
    if (!stat.isFile() || !stat.size) throw new Error('Release asset is empty: ' + name);
    const digest = sha512(file);
    if (expected && (expected.sha512 !== digest || expected.size != null && expected.size !== stat.size)) throw new Error('Release checksum or size mismatch: ' + name);
    assets.set(name, { name, size: stat.size, sha512: digest });
  }
  for (const platform of platforms) {
    const [metadata, ...required] = EXPECTED[platform]; asset(metadata);
    const info = yaml.load(fs.readFileSync(path.join(root, metadata), 'utf8'));
    if (info?.version !== version || !Array.isArray(info.files) || !info.files.length) throw new Error('Metadata version or file list is wrong: ' + metadata);
    for (const row of info.files) asset(row.url, row);
    if (info.path) asset(info.path, { sha512: info.sha512 });
    for (const pattern of required) if (!info.files.some(row => pattern.test(row.url))) throw new Error('Missing installer for ' + platform + ': ' + pattern);
    for (const row of info.files) if (fs.existsSync(path.join(root, row.url + '.blockmap'))) asset(row.url + '.blockmap');
  }
  return { version, tag: 'v' + version, repository: `${FEED.owner}/${FEED.repo}`, platforms,
    complete: Object.keys(EXPECTED).every(p => platforms.includes(p)), assets: [...assets.values()] };
}
if (require.main === module) {
  try {
    const [dir, version, ...platforms] = process.argv.slice(2);
    const report = validate(path.resolve(dir), version, platforms.length ? platforms : undefined);
    fs.writeFileSync(path.join(dir, 'release-manifest.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(`${report.assets.length} verified assets for ${report.tag}; ${report.complete ? 'all platforms present' : 'partial platform validation only'}. No upload performed.`);
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
module.exports = { validate };
