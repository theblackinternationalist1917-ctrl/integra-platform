'use strict';
// Only byte-for-byte published files may bypass checks meant for application-owned source.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
function publishedCourseLibraries(root) {
  const base = path.join(root, 'src/renderer/vendor/course-libraries'), files = new Set();
  const rows = JSON.parse(fs.readFileSync(path.join(base, 'manifest.json'), 'utf8'));
  for (const row of rows) {
    if (!/^[a-z-]+$/.test(row.package) || row.license !== 'MIT' || !row.version || !row.npmIntegrity?.startsWith('sha512-')) throw new Error('Invalid course library manifest');
    if (!Object.keys(row.sha256).some(name => /^LICENSE/i.test(name))) throw new Error(`${row.package} must ship its licence`);
    for (const [name, expected] of Object.entries(row.sha256)) {
      if (path.basename(name) !== name) throw new Error('Library manifest names must be local files');
      const file = path.join(base, row.package, name), actual = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      if (actual !== expected) throw new Error(`${row.package}/${name} differs from the pinned published file`);
      files.add(file);
    }
  }
  return files;
}
module.exports = { publishedCourseLibraries };
