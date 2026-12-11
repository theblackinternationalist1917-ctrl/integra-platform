export const operationId = () => crypto.randomUUID();
export function contentNode(n) {
  const copy = structuredClone(n); delete copy.status; delete copy.legacyAssessment; return copy;
}
export function newCard(parent = null, kind = 'goal', individual = false) {
  return { id: crypto.randomUUID().replaceAll('-', '').slice(0, 16), title: kind === 'frame' ? 'New frame' : kind === 'milestone' ? 'New milestone' : 'New goal',
    detail: '', parent, kind, due: null, dependencies: [], contribution: individual ? 'individual' : 'group',
    policy: individual ? 'individual' : 'any', materials: [] };
}
export function snapshot(doc) {
  return structuredClone({ title: doc.title, nodes: doc.nodes.map(contentNode).sort((a, b) => a.id.localeCompare(b.id)), overview: doc.overview, board: doc.board });
}
export function difference(from, to) {
  const out = [], before = new Map(from.nodes.map(n => [n.id, n])), after = new Map(to.nodes.map(n => [n.id, n]));
  // Parents before children for recreation; children before parents for removal.
  const depth = (n, map) => { let d = 0; while (n.parent && map.has(n.parent)) { d++; n = map.get(n.parent); } return d; };
  for (const n of [...from.nodes].sort((a, b) => depth(b, before) - depth(a, before))) if (!after.has(n.id)) out.push({ action: 'remove', id: n.id });
  for (const n of [...to.nodes].sort((a, b) => depth(a, after) - depth(b, after)))
    if (JSON.stringify(before.get(n.id)) !== JSON.stringify(n)) out.push({ action: 'put', node: contentNode(n) });
  if (from.title !== to.title) out.push({ action: 'title', value: to.title });
  if (JSON.stringify(from.overview) !== JSON.stringify(to.overview)) out.push({ action: 'overview', value: to.overview });
  if (JSON.stringify(from.board) !== JSON.stringify(to.board)) out.push({ action: 'arrange', board: to.board });
  return out;
}
// The board as the rest of Goals reads it (Up next, Upcoming, the plan cards): children in the
// board's own order — positions sorted by y, then x — so what you arrange is what comes next.
export function asGoalPlan(doc) {
  const at = id => doc.board?.positions?.[id] || { x: 0, y: 0 };
  const build = parent => doc.nodes.filter(n => n.parent === parent).sort((a, b) => at(a.id).y - at(b.id).y || at(a.id).x - at(b.id).x).map(n => ({ ...n,
    actionable: doc.source.plan ? !n.legacyAssessment : !doc.archivedGroup && doc.own.some(r => r.item === n.id && r.state === 'required'),
    kind: n.kind === 'goal' ? 'task' : n.kind === 'assessment' ? 'problems' : n.kind, ordered: false, children: build(n.id) }));
  return { id: doc.key, title: doc.title, boardPlan: true, children: build(null), points: false, mode: 'manual', shared: doc.shared ? { name: 'Vault' } : null };
}
