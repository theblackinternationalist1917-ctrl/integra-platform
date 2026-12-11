// Counts summarize content; only the domain reducer's explicit phase requirements gate readiness.
export function collectiveSummary(nodes, parent = null) {
  const descendants = new Set([parent]); let changed;
  do { changed = false; for (const n of nodes) if (descendants.has(n.parent) && !descendants.has(n.id)) { descendants.add(n.id); changed = true; } } while (changed);
  const work = nodes.filter(n => n.id !== parent && descendants.has(n.id) && n.kind !== 'frame' && n.contribution !== 'individual');
  return { total: work.length, done: work.filter(n => n.status === 'done').length };
}
