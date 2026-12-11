// Shared geometry for ink and attached pen connections. Goal relationships are unchanged.
export function inkPath(points) {
  if (!points.length) return '';
  let d = `M${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i], q = points[i + 1];
    d += ` Q${p.x} ${p.y} ${(p.x + q.x) / 2} ${(p.y + q.y) / 2}`;
  }
  return d + ` L${points.at(-1).x} ${points.at(-1).y}`;
}
export const nodeRadius = n => n.depth === 0 ? 34 : 29;
const interpolate = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const at = (points, t) => interpolate(points[Math.floor(t)], points[Math.min(points.length - 1, Math.floor(t) + 1)], t % 1);

/** Detect circle contact across segments, even when a fast pen move skips over a node. */
export function strokeConnections(points, nodes, smooth = true) {
  const contacts = [];
  for (const node of nodes) {
    let previous;
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i], b = points[i + 1], dx = b.x - a.x, dy = b.y - a.y;
      const x = a.x - node.x, y = a.y - node.y, aa = dx * dx + dy * dy;
      if (!aa) continue;
      const bb = 2 * (x * dx + y * dy), cc = x * x + y * y - nodeRadius(node) ** 2;
      const disc = bb * bb - 4 * aa * cc;
      if (disc < 0) continue;
      const enter = Math.max(0, (-bb - Math.sqrt(disc)) / (2 * aa));
      const exit = Math.min(1, (-bb + Math.sqrt(disc)) / (2 * aa));
      if (enter > exit || exit < 0 || enter > 1) continue;
      if (previous && previous.end >= i + enter - 0.0001) previous.end = i + exit;
      else { previous = { node, start: i + enter, end: i + exit }; contacts.push(previous); }
    }
  }
  contacts.sort((a, b) => a.start - b.start);
  const links = [];
  for (let i = 1; i < contacts.length; i++) {
    const a = contacts[i - 1], b = contacts[i];
    if (a.node.id === b.node.id || a.end >= b.start) continue;
    const dx = b.node.x - a.node.x, dy = b.node.y - a.node.y, distance = Math.hypot(dx, dy) || 1;
    const fromAnchor = { x: dx / distance, y: dy / distance }, toAnchor = { x: -dx / distance || 0, y: -dy / distance || 0 };
    const rim = (node, anchor) => ({ x: node.x + anchor.x * nodeRadius(node), y: node.y + anchor.y * nodeRadius(node) });
    const samples = [at(points, a.end), ...points.slice(Math.floor(a.end) + 1, Math.ceil(b.start)), at(points, b.start)];
    const attached = attachedPoints(samples, rim(a.node, fromAnchor), rim(b.node, toAnchor));
    links.push({ from: a.node.id, to: b.node.id, style: 'freehand', fromAnchor, toAnchor,
      points: smooth ? straighten(attached) : attached });
  }
  // A connector ends at its contacted goals. Lead-in and overshoot tails are not separate sketches.

  return links;
}

/** The smoothest version of a drawn connection. The wobble a hand adds is not intent: a stroke that
 *  only wanders becomes the straight line between its ends, and one that genuinely bows keeps the bow
 *  as a single clean curve through its deepest point. The ends are the rim contact points the anchors
 *  are measured from, so they are never moved. */
export function straighten(points, slack = 0.03) {
  if (!points || points.length < 3) return points || [];
  const a = points[0], b = points.at(-1);
  const dx = b.x - a.x, dy = b.y - a.y, chord = Math.hypot(dx, dy);
  if (chord < 1) return points;                       // no direction to correct towards
  let apex = null, bow = 0;
  for (const p of points) {
    const side = (dx * (p.y - a.y) - dy * (p.x - a.x)) / chord;   // signed distance from the chord
    if (Math.abs(side) > Math.abs(bow)) { bow = side; apex = p; }
  }
  if (!apex || Math.abs(bow) <= Math.max(3, chord * slack)) return [a, b];
  return [a, apex, b];
}

export function attachedPoints(points, start, end) {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) lengths.push(lengths.at(-1) + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  const a = points[0], b = points.at(-1), total = lengths.at(-1) || 1;
  return points.map((p, i) => {
    const t = lengths[i] / total;
    return { x: p.x + (start.x - a.x) * (1 - t) + (end.x - b.x) * t,
      y: p.y + (start.y - a.y) * (1 - t) + (end.y - b.y) * t };
  });
}

export function pulledPoints(points, at, destination) {
  if (points.length === 2) points = [points[0], at, points[1]];
  let nearest = 1;
  for (let i = 1; i < points.length - 1; i++)
    if (Math.hypot(points[i].x - at.x, points[i].y - at.y) < Math.hypot(points[nearest].x - at.x, points[nearest].y - at.y)) nearest = i;
  const center = points[nearest], reach = Math.max(60, Math.hypot(destination.x - at.x, destination.y - at.y) * 1.5);
  return points.map((p, i) => {
    const amount = i === 0 || i === points.length - 1 ? 0 : Math.exp(-(Math.hypot(p.x - center.x, p.y - center.y) ** 2) / (reach * reach));
    return { x: p.x + (destination.x - at.x) * amount, y: p.y + (destination.y - at.y) * amount };
  });
}
