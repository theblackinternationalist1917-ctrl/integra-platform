// Board geometry is presentation only. Positions are relative to the one containment parent.
import { assert, exact, id, unique } from './validate.js';
export function board(raw = { positions: {}, links: [] }, ids = null) {
  exact(raw, ['positions', 'links']); exact(raw.positions, [], Object.keys(raw.positions));
  assert(Object.keys(raw.positions).length <= 1000);
  for (const [key, p] of Object.entries(raw.positions)) {
    id(key); assert(!ids || ids.has(key)); exact(p, ['x', 'y']);
    assert([p.x, p.y].every(n => Number.isFinite(n) && n >= 0 && n <= 100000), 'Invalid board position');
  }
  unique(raw.links, l => `${l.from}:${l.to}`, 1000);
  for (const l of raw.links) {
    exact(l, ['from', 'to']); id(l.from); id(l.to);
    assert(l.from !== l.to && (!ids || ids.has(l.from) && ids.has(l.to)));
  }
  return raw;
}
const GAP = 32, CARD = { width: 288, height: 168 };
// Every card, a frame included, is an index card on its parent's page: a frame shows as a stack
// and opens to a page of its own, so geometry never nests. `focus` names the page to lay out.
export function layoutBoard(nodes, data = { positions: {}, links: [] }, _collapsed = null, focus = null) {
  const boxes = new Map();
  const visit = parent => {
    const children = nodes.filter(n => n.parent === parent);
    let right = 0, bottom = 0;
    const occupied = [];
    children.forEach(n => {
      const frame = n.kind === 'frame' || nodes.some(c => c.parent === n.id), { width, height } = CARD;
      let p = data.positions[n.id];
      if (!p) {
        p = { x: GAP, y: GAP };
        const reserved = children.filter(c => c.id !== n.id && data.positions[c.id]).map(c => ({ ...data.positions[c.id], ...CARD }));
        while ([...occupied, ...reserved].some(b => p.x < b.x + b.width + GAP && p.x + width + GAP > b.x && p.y < b.y + b.height + GAP && p.y + height + GAP > b.y)) {
          p = p.x + width * 2 + GAP * 2 <= 1400 ? { x: p.x + width + GAP, y: p.y } : { x: GAP, y: p.y + height + GAP };
        }
      }
      const box = { ...p, width, height, frame, node: n }; occupied.push(box);
      boxes.set(n.id, box); right = Math.max(right, box.x + width); bottom = Math.max(bottom, box.y + height);
      if (frame) visit(n.id);
    });
    return { width: right, height: bottom };
  };
  // Lay out every page so default positions exist everywhere; the size is the shown page's.
  visit(null); const size = focus ? pageSize(focus) : pageSize(null);
  function pageSize(parent) {
    let width = 0, height = 0;
    for (const n of nodes) if (n.parent === parent) { const b = boxes.get(n.id); width = Math.max(width, b.x + b.width); height = Math.max(height, b.y + b.height); }
    return { width, height };
  }
  return { boxes, width: Math.max(940, size.width + 80), height: Math.max(600, size.height + 80) };
}
export function selectedRoots(nodes, selected) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  return nodes.filter(n => selected.has(n.id) && !ancestors(n, byId).some(id => selected.has(id))).map(n => n.id);
}
function ancestors(node, byId) {
  const out = []; let p = node.parent;
  while (p && byId.has(p) && !out.includes(p)) { out.push(p); p = byId.get(p).parent; }
  return out;
}
export function validateContainment(nodes) {
  unique(nodes, n => n.id); const byId = new Map(nodes.map(n => [n.id, n]));
  for (const n of nodes) {
    const seen = new Set([n.id]); let parent = n.parent;
    while (parent !== null) { assert(byId.has(parent) && !seen.has(parent), 'Invalid containment'); seen.add(parent); parent = byId.get(parent).parent; }
    assert(seen.size <= 9, 'Boards nest at most eight deep');
  }
}
