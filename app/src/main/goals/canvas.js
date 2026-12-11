'use strict';
// Canvas edits describe presentation only. The goal tree remains the progression model.
const { validColor } = require('./colors');
const SIDES = ['top', 'right', 'bottom', 'left'];
const BACKGROUNDS = ['dots', 'grid', 'plain'];
const STYLES = ['auto', 'straight', 'curved', 'elbow', 'freehand'];
function cleanConnection(link) {
  const out = { from: link.from, to: link.to };
  for (const key of ['fromSide', 'toSide']) if (SIDES.includes(link[key])) out[key] = link[key];
  if (STYLES.includes(link.style)) out.style = link.style;
  if (typeof link.hidden === 'boolean') out.hidden = link.hidden;
  for (const key of ['fromAnchor', 'toAnchor']) {
    const p = link[key], norm = Math.hypot(p?.x, p?.y);
    if (Number.isFinite(p?.x) && Number.isFinite(p?.y) && Number.isFinite(norm) && norm > 0)
      out[key] = Math.abs(norm - 1) < 1e-12 ? { x: p.x, y: p.y } : { x: p.x / norm, y: p.y / norm };
  }
  if (Array.isArray(link.points)) {
    const points = link.points.slice(0, 1000).filter(p => Number.isFinite(p?.x) && Number.isFinite(p?.y) && Math.abs(p.x) <= 100000 && Math.abs(p.y) <= 100000)
      .map(p => ({ x: p.x, y: p.y }));
    if (points.length >= 2) out.points = points;
  }
  if (validColor(link.color)) out.color = link.color;
  if (Number.isFinite(link.width)) out.width = Math.max(1, Math.min(12, link.width));
  if (Array.isArray(link.waypoints)) out.waypoints = link.waypoints.slice(0, 20)
    .filter(p => Number.isFinite(p?.x) && Number.isFinite(p?.y) && Math.abs(p.x) <= 100000 && Math.abs(p.y) <= 100000)
    .map(p => ({ x: p.x, y: p.y }));
  return out;
}
function cleanCanvas(input, children) {
  const ids = new Set();
  const treeEdges = new Set();
  const visit = (nodes, parent) => { for (const n of nodes || []) {
    ids.add(n.id); if (parent) treeEdges.add(JSON.stringify([parent, n.id])); visit(n.children, n.id);
  } };
  visit(children);
  const positions = {}, nodeColors = {};
  for (const id of ids) if (validColor(input?.nodeColors?.[id])) nodeColors[id] = input.nodeColors[id];
  for (const id of ids) {
    const p = input?.positions?.[id];
    if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) {
      positions[id] = { x: Math.min(100000, Math.max(-100000, p.x)), y: Math.min(100000, Math.max(-100000, p.y)) };
    }
  }
  const links = [], seen = new Set();
  for (const link of (Array.isArray(input?.links) ? input.links : []).slice(0, 1000)) {
    if (!ids.has(link?.from) || !ids.has(link?.to) || link.from === link.to) continue;
    const key = [link.from, link.to].sort().join(':');
    if (seen.has(key)) continue;
    seen.add(key);
    links.push(cleanConnection(link));
  }
  const routes = [], routed = new Set();
  for (const route of (Array.isArray(input?.routes) ? input.routes : []).slice(0, 1000)) {
    const key = JSON.stringify([route?.from, route?.to]);
    if (!treeEdges.has(key) || routed.has(key)) continue;
    routed.add(key); routes.push(cleanConnection(route));
  }
  const drawings = [], strokes = new Set();
  for (const drawing of (Array.isArray(input?.drawings) ? input.drawings : []).slice(0, 200)) {
    if (typeof drawing?.id !== 'string' || !/^[\w-]{1,80}$/.test(drawing.id) || strokes.has(drawing.id)) continue;
    const points = (Array.isArray(drawing.points) ? drawing.points : []).slice(0, 1000)
      .filter(p => Number.isFinite(p?.x) && Number.isFinite(p?.y) && Math.abs(p.x) <= 100000 && Math.abs(p.y) <= 100000)
      .map(p => ({ x: p.x, y: p.y }));
    if (points.length < 2) continue;
    strokes.add(drawing.id);
    drawings.push({ id: drawing.id, points, color: validColor(drawing.color) ? drawing.color : 'muted',
      width: Number.isFinite(drawing.width) ? Math.max(1, Math.min(12, drawing.width)) : 3 });
  }
  return { positions, links, ...(Object.keys(nodeColors).length ? { nodeColors } : {}), ...(['dots', 'grid'].includes(input?.background) ? { background: input.background } : {}), ...(routes.length ? { routes } : {}), ...(drawings.length ? { drawings } : {}) };
}
module.exports = { cleanCanvas, cleanConnection, SIDES, STYLES, BACKGROUNDS };
