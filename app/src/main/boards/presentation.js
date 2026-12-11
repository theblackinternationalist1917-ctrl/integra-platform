'use strict';
function cleanBoard(raw, children) {
  const ids = new Set();
  const visit = nodes => { for (const n of nodes || []) { ids.add(n.id); visit(n.children); } }; visit(children);
  const positions = {}, links = [];
  for (const id of ids) {
    const p = raw?.positions?.[id];
    if (p && [p.x, p.y].every(n => Number.isFinite(n) && n >= 0 && n <= 100000)) positions[id] = { x: p.x, y: p.y };
  }
  for (const l of (Array.isArray(raw?.links) ? raw.links : []).slice(0, 1000))
    if (ids.has(l?.from) && ids.has(l?.to) && l.from !== l.to && !links.some(v => v.from === l.from && v.to === l.to)) links.push({ from: l.from, to: l.to });
  return { positions, links };
}
function overview(raw) {
  if (!raw) return undefined;
  if (raw.kind === 'note' && /^[a-zA-Z0-9_-]{1,96}$/.test(raw.note || '') && !Object.hasOwn(Object.prototype, raw.note) && raw.note !== 'prototype') return { kind: 'note', note: raw.note, content: '' };
  if (raw.kind === 'inline' && typeof raw.content === 'string' && raw.content.length <= 100000) return { kind: 'inline', note: null, content: raw.content };
  throw new Error('Invalid Overview document');
}
const safeOverview = raw => { try { return overview(raw); } catch { return undefined; } };
module.exports = { cleanBoard, overview, safeOverview };
