'use strict';
/*
 * References (refs/registry.js) offered to the window: resolved in batches, opened by address, and
 * searched for the picker. A reference only ever opens a view. Nothing here acts on the item.
 */
const registry = require('./refs/registry');
const { parseRef } = require('./refs/parse');
const { plansResolver } = require('./refs/plans');
const { coursesResolver } = require('./refs/courses');
const { quickNotesResolver } = require('./refs/quicknotes');
const { filesResolver } = require('./refs/files');
const { webResolver } = require('./refs/web');

/** A string from the window as a reference: an integra:// address, an http(s) address or a vault path. */
function asRef(value) {
  if (typeof value !== 'string' || value.length > 2000) return null;
  if (value.startsWith('integra://')) return parseRef(value);
  if (/^https?:\/\//i.test(value)) return { kind: 'web', url: value };
  const [path, anchor] = value.split('#');
  return { kind: 'file', path, anchor: anchor || null };
}

function registerRefs({ ipcMain, vault, goals, courses, quickNotes }) {
  registry.register('plan', plansResolver(goals));
  registry.register('course', coursesResolver(courses));
  registry.register('quicknote', quickNotesResolver(quickNotes));
  registry.register('file', filesResolver(vault));
  registry.register('web', webResolver);
  const ctx = () => ({ vault });
  ipcMain.handle('refs:resolve', (_e, refs) => registry.resolve((Array.isArray(refs) ? refs : []).map(asRef), ctx()));
  ipcMain.handle('refs:open', (_e, ref) => registry.open(asRef(ref), ctx()));
  ipcMain.handle('refs:search', (_e, query, options) => registry.search(query, ctx(), { kinds: Array.isArray(options?.kinds) ? options.kinds.map(String) : undefined, limit: Number(options?.limit) || 20 }));
}

module.exports = { registerRefs, asRef };
