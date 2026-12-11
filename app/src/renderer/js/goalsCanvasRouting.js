// Visual links use quiet orthogonal gutters; hierarchy edges retain their existing curves.
// Routing is presentation only and works with both aligned layouts and freely dragged nodes.
import { inkPath, attachedPoints, nodeRadius as radius } from './goalsCanvasOrganic.js';
const length = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const box = n => ({ id: n.id, left: n.x - 94, right: n.x + 94, top: n.y - 42, bottom: n.y + 82 });
const vectors = { top: [0, -1], right: [1, 0], bottom: [0, 1], left: [-1, 0] };
export function facingSide(a, b) {
  return Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? (b.x >= a.x ? 'right' : 'left') : (b.y >= a.y ? 'bottom' : 'top');
}
export function portPoint(n, side) {
  const [x, y] = vectors[side];
  return { x: n.x + x * radius(n), y: n.y + y * radius(n) };
}
export function endpoints(a, b, link = {}) {
  const fromSide = link.fromSide || facingSide(a, b), toSide = link.toSide || facingSide(b, a);
  const anchored = (n, anchor, side) => anchor ? { x: n.x + anchor.x * radius(n), y: n.y + anchor.y * radius(n) } : portPoint(n, side);
  return { start: anchored(a, link.fromAnchor, fromSide), end: anchored(b, link.toAnchor, toSide), fromSide, toSide };
}

function compact(points) {
  const out = [];
  for (const p of points) {
    if (out.length && !length(out.at(-1), p)) continue;
    while (out.length > 1) {
      const a = out.at(-2), b = out.at(-1);
      if ((a.x === b.x && b.x === p.x && (b.y - a.y) * (p.y - b.y) >= 0)
        || (a.y === b.y && b.y === p.y && (b.x - a.x) * (p.x - b.x) >= 0)) out.pop();
      else break;
    }
    out.push(p);
  }
  return out;
}

function crosses(a, b, r) {
  return a.x === b.x
    ? a.x > r.left && a.x < r.right && Math.max(a.y, b.y) > r.top && Math.min(a.y, b.y) < r.bottom
    : a.y > r.top && a.y < r.bottom && Math.max(a.x, b.x) > r.left && Math.min(a.x, b.x) < r.right;
}

/** Choose short gutters that clear medallions AND their labels. Bounded candidates keep dragging cheap. */
export function connectionPoints(a, b, nodes, index = 0) {
  const boxes = nodes.map(box), middle = (a.y + b.y) / 2;
  const ys = [...new Set([a.y, b.y, middle, ...boxes.flatMap(r => [r.top - 16, r.bottom + 16])])];
  ys.sort((u, v) => Math.abs(u - middle) - Math.abs(v - middle) || u - v);
  const lanes = [...new Set([...ys.slice(0, 12), Math.min(...ys), Math.max(...ys)])];
  let best, bestScore = Infinity;
  const gutter = 112 + (index % 3) * 8;
  for (const sideA of [1, -1]) for (const sideB of [-1, 1]) for (const y of lanes) {
    const start = { x: a.x + sideA * radius(a), y: a.y };
    const end = { x: b.x + sideB * radius(b), y: b.y };
    const ax = a.x + sideA * gutter, bx = b.x + sideB * gutter;
    const points = compact([start, { x: ax, y: a.y }, { x: ax, y }, { x: bx, y }, { x: bx, y: b.y }, end]);
    let score = (points.length - 2) * 24;
    for (let i = 1; i < points.length; i++) {
      score += length(points[i - 1], points[i]);
      for (const r of boxes) {
        if ((i === 1 && r.id === a.id) || (i === points.length - 1 && r.id === b.id)) continue;
        if (crosses(points[i - 1], points[i], r)) score += 1000000;
      }
    }
    if (score < bestScore) { bestScore = score; best = points; }
  }
  return best;
}

function roundedPath(points) {
  let d = `M${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1], at = points[i], next = points[i + 1];
    const r = Math.min(12, length(prev, at) / 2, length(at, next) / 2);
    const before = { x: at.x + Math.sign(prev.x - at.x) * r, y: at.y + Math.sign(prev.y - at.y) * r };
    const after = { x: at.x + Math.sign(next.x - at.x) * r, y: at.y + Math.sign(next.y - at.y) * r };
    d += ` L${before.x} ${before.y} Q${at.x} ${at.y} ${after.x} ${after.y}`;
  }
  return d + ` L${points.at(-1).x} ${points.at(-1).y}`;
}

/** Explicit geometry is never rerouted around labels: the person's endpoints and bends win. */
export function connectionPath(a, b, nodes, index = 0, link = {}) {
  if (link.style === 'freehand' && link.points?.length >= 2) {
    const { start, end } = endpoints(a, b, link);
    return inkPath(attachedPoints(link.points, start, end));
  }
  if ((!link.style || link.style === 'auto') && !link.fromSide && !link.toSide && !link.waypoints?.length)
    return roundedPath(connectionPoints(a, b, nodes, index));
  const { start, end, fromSide, toSide } = endpoints(a, b, link);
  const points = [start, ...(link.waypoints || []), end];
  if (link.style === 'curved') {
    let d = `M${start.x} ${start.y}`;
    for (let i = 0; i < points.length - 1; i++) {
      const p = points[i], q = points[i + 1], prev = points[i - 1] || p, next = points[i + 2] || q;
      const reach = Math.max(20, Math.hypot(q.x - p.x, q.y - p.y) / 3);
      const u = vectors[fromSide], v = vectors[toSide];
      const c = i === 0 ? { x: p.x + u[0] * reach, y: p.y + u[1] * reach }
        : { x: p.x + (q.x - prev.x) / 6, y: p.y + (q.y - prev.y) / 6 };
      const z = i === points.length - 2 ? { x: q.x + v[0] * reach, y: q.y + v[1] * reach }
        : { x: q.x - (next.x - p.x) / 6, y: q.y - (next.y - p.y) / 6 };
      d += ` C${c.x} ${c.y} ${z.x} ${z.y} ${q.x} ${q.y}`;
    }
    return d;
  }
  if (link.style === 'straight' || points.length > 2)
    return points.map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.y}`).join(' ');
  if (start.x === end.x || start.y === end.y) return `M${start.x} ${start.y} L${end.x} ${end.y}`;
  const u = vectors[fromSide], v = vectors[toSide], lead = 45;
  const p = { x: start.x + u[0] * lead, y: start.y + u[1] * lead };
  const q = { x: end.x + v[0] * lead, y: end.y + v[1] * lead };
  const middle = u[0] ? [{ x: (p.x + q.x) / 2, y: p.y }, { x: (p.x + q.x) / 2, y: q.y }]
    : [{ x: p.x, y: (p.y + q.y) / 2 }, { x: q.x, y: (p.y + q.y) / 2 }];
  return roundedPath(compact([start, p, ...middle, q, end]));
}
