'use strict';
/*
 * latest-mac.yml for a release: the file electron-updater reads to learn the newest version and
 * each installer's sha512 (src/main/appUpdates.js). electron-builder writes the Windows and Linux
 * ones; the Mac app is assembled by package-app.js, so this writes the same format for its DMGs.
 * Hashed last, after signing and stapling, which change the DMG.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const yaml = require('js-yaml');

function sha512(file) {
  const hash = crypto.createHash('sha512'), buffer = Buffer.alloc(1 << 20), fd = fs.openSync(file, 'r');
  try { for (let n; (n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, n)); }
  finally { fs.closeSync(fd); }
  return hash.digest('base64');
}

/** The update info for every Integra-<version>-*.dmg in `dir`. */
function macUpdateInfo(dir, version, now = new Date()) {
  const names = fs.readdirSync(dir).filter(name => name.startsWith(`Integra-${version}-`) && name.endsWith('.dmg')).sort();
  if (!names.length) throw new Error(`No Integra-${version} DMGs in ${dir}`);
  const files = names.map(name => ({ url: name, sha512: sha512(path.join(dir, name)), size: fs.statSync(path.join(dir, name)).size }));
  return { version, files, path: files[0].url, sha512: files[0].sha512, releaseDate: now.toISOString() };
}

function writeMacUpdateInfo(dir, version) {
  const file = path.join(dir, 'latest-mac.yml');
  fs.writeFileSync(file, yaml.dump(macUpdateInfo(dir, version), { lineWidth: -1 }));
  return file;
}

module.exports = { macUpdateInfo, writeMacUpdateInfo, sha512 };
