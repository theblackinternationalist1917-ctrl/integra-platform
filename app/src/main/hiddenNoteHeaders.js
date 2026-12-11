'use strict';
// The file tree needs feed-set headers, not backlinks, term counts or PDF extraction.
// Keep this independent of index.build(): a slow document must never hold the tree empty.
const { propertiesIn } = require('./vaultIndex');
const { capture, assertCurrent } = require('./vaultBoundary');
const caches = new WeakMap();

async function header(vault, path) {
  const chunks = [];
  let offset = 0;
  for (;;) {
    const length = offset ? 4096 : 512;
    const bytes = await vault.readRange(path, offset, offset + length);
    chunks.push(bytes);
    offset += bytes.length;
    const text = Buffer.concat(chunks).toString('utf8'), lines = text.split('\n');
    if (!/^\s*-{0,3}\s*$/.test(lines[0])) return '';
    // Do not interpret an incomplete line at the boundary of a read as a delimiter.
    if (bytes.length === length) lines.pop();
    if (lines.length && lines[0].trim() !== '---') return '';
    const end = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
    if (end >= 0) return lines.slice(0, end + 1).join('\n');
    if (bytes.length < length) return ''; // no complete frontmatter block
  }
}

/**
 * `budgetMs` keeps a first load fast: past it the tree is answered with what is known, the scan
 * carries on in the background, and `onLate` is called when it finds notes that should be hidden.
 */
async function hiddenHeaders(index, nodes, { budgetMs = 0, onLate } = {}) {
  const vault = index.vault, owner = capture(vault);
  let cache = caches.get(index);
  if (!cache || cache.root !== owner.root || cache.generation !== owner.generation || cache.indexGeneration !== index.generation) {
    cache = { ...owner, indexGeneration: index.generation, files: new Map() };
    caches.set(index, cache);
  }
  const files = [];
  const walk = list => { for (const node of list) {
    if (node.kind === 'dir') walk(node.children || []);
    else if (node.editable) files.push(node);
  } };
  walk(nodes);
  const hidden = new Set(), seen = new Set(files.map(n => n.path));
  let next = 0;
  const scan = Promise.all(Array.from({ length: Math.min(8, files.length) }, async () => {
    while (next < files.length) {
      const node = files[next++];
      assertCurrent(vault, owner);
      let entry = cache.files.get(node.path);
      if (!entry || entry.mtimeMs !== node.mtimeMs || entry.size !== node.size) {
        try {
          const indexed = index.files.get(node.path);
          const properties = indexed && indexed.mtimeMs === node.mtimeMs
            ? indexed.properties || [] : await propertiesIn(await header(vault, node.path));
          assertCurrent(vault, owner);
          entry = { mtimeMs: node.mtimeMs, size: node.size,
            hidden: properties.some(p => p.key === 'integra' && p.values.includes('feeds')) };
          cache.files.set(node.path, entry);
        } catch {
          assertCurrent(vault, owner);
          cache.files.delete(node.path); // retry unreadable or changing notes on the next refresh
          continue;
        }
      }
      if (entry.hidden) hidden.add(node.path);
    }
  })).then(() => {
    assertCurrent(vault, owner);
    for (const path of cache.files.keys()) if (!seen.has(path)) cache.files.delete(path);
  });
  if (!budgetMs || !onLate) { await scan; return hidden; }
  const finished = await Promise.race([scan.then(() => true), new Promise(r => setTimeout(r, budgetMs, false))]);
  if (!finished) scan.then(() => { if (hidden.size) onLate(); }).catch(() => {});
  return hidden;
}

module.exports = { hiddenHeaders };
