// Presentation data never changes parents, sibling order, grades or derived goal states.
import { attachedPoints } from './goalsCanvasOrganic.js';
import { endpoints } from './goalsCanvasRouting.js';
export const canvasCopy = (value) => structuredClone({ positions: value?.positions || {}, links: value?.links || [],
  ...(value?.nodeColors && Object.keys(value.nodeColors).length ? { nodeColors: value.nodeColors } : {}),
  ...(['dots', 'grid'].includes(value?.background) ? { background: value.background } : {}),
  ...(value?.routes?.length ? { routes: value.routes } : {}), ...(value?.drawings?.length ? { drawings: value.drawings } : {}) });

export function canvasBounds(nodes, canvas) {
  const bends = [...(canvas?.links || []), ...(canvas?.routes || [])].filter(l => !l.hidden).flatMap(l => {
    const a = nodes.find(n => n.id === l.from), b = nodes.find(n => n.id === l.to);
    if (l.style === 'freehand' && l.points?.length && a && b) {
      const { start, end } = endpoints(a, b, l); return attachedPoints(l.points, start, end);
    }
    return l.waypoints || [];
  })
    .concat((canvas?.drawings || []).flatMap(d => d.points));
  if (!nodes.length && !bends.length) return { left: 0, top: 0, right: 260, bottom: 190 };
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  const include = (p, x, above, below = above) => {
    bounds.left = Math.min(bounds.left, p.x - x); bounds.right = Math.max(bounds.right, p.x + x);
    bounds.top = Math.min(bounds.top, p.y - above); bounds.bottom = Math.max(bounds.bottom, p.y + below);
  };
  for (const n of nodes) include(n, 160, 70, 100);
  for (const p of bends) include(p, 24, 24);
  return bounds;
}

export function linked(canvas, from, to) {
  return from === to || (canvas?.links || []).some((l) =>
    (l.from === from && l.to === to) || (l.from === to && l.to === from));
}

/** Connect the closest sides, including goals moved above or behind their parent. */
export function connectionCurve(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  const sign = Math.sign(horizontal ? dx : dy) || 1;
  const radius = (n) => n.depth === 0 ? 34 : 29;
  const start = { x: a.x + (horizontal ? sign * radius(a) : 0), y: a.y + (horizontal ? 0 : sign * radius(a)) };
  const end = { x: b.x - (horizontal ? sign * radius(b) : 0), y: b.y - (horizontal ? 0 : sign * radius(b)) };
  const bend = Math.max(45, Math.abs(horizontal ? dx : dy) / 2);
  return `M${start.x} ${start.y} C${start.x + (horizontal ? sign * bend : 0)} ${start.y + (horizontal ? 0 : sign * bend)} ${end.x - (horizontal ? sign * bend : 0)} ${end.y - (horizontal ? 0 : sign * bend)} ${end.x} ${end.y}`;
}
