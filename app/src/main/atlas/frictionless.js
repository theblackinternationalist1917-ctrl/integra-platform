'use strict';
/*
 * Frictionless Data Packages in (plan 02 §5.1a): a `datapackage.json` names resources — CSV tables with a Table
 * Schema, or GeoJSON — with their own sources and licences. Tabular resources become tables for the usual mapping
 * sheet; their licence and sources travel into the layer. Resources are read from beside the package file, never
 * from a path that leaves its folder, or (inline) from the package itself.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const tabular = require('./tabular');

async function readPackageTables(pkg, folder) {
  if (!pkg || !Array.isArray(pkg.resources)) throw new Error('This datapackage.json lists no resources');
  const tables = [];
  for (const r of pkg.resources.slice(0, 50)) {
    const licence = (r.licenses || pkg.licenses || [])[0]?.name || (r.licenses || pkg.licenses || [])[0]?.title || null;
    let records = null, headers = null;
    if (Array.isArray(r.data)) { records = r.data.slice(0, tabular.MAX_ROWS).map((x) => (Array.isArray(x) ? null : x)).filter(Boolean); headers = [...new Set(records.flatMap((x) => Object.keys(x)))]; }
    else if (typeof r.path === 'string' && /\.(csv|tsv)$/i.test(r.path)) {
      const file = path.resolve(folder, r.path);
      if (!file.startsWith(path.resolve(folder) + path.sep)) continue; // a resource outside the package folder is not read
      const text = await fs.readFile(file, 'utf8');
      ({ headers, records } = tabular.asRecords(tabular.parseCsv(text, /\.tsv$/i.test(r.path) ? '\t' : tabular.sniff(text))));
    }
    if (!records) continue;
    tables.push({ name: String(r.title || r.name || `Resource ${tables.length + 1}`).slice(0, 100), headers, records, licence, sources: r.sources || pkg.sources || [] });
  }
  if (!tables.length) throw new Error('No table in this package could be read (CSV resources beside it, or inline data)');
  return tables;
}

module.exports = { readPackageTables };
