'use strict';
const { legacyFolder } = require('./paths');
function fileRecord(entry, rel) {
  const original = entry.originalPath || entry.path, record = { ...entry, path: rel, pathVersion: 2 };
  delete record.originalPath;
  if (original !== rel) record.originalPath = original;
  return record;
}
function folderRecord(raw, value, rel) {
  const original = legacyFolder(value?.originalPath) || raw;
  return { pathVersion: 2, ...(original !== rel ? { originalPath: original } : {}) };
}
module.exports = { fileRecord, folderRecord };
