/*
 * Where each goal sits on the map: a tree drawn left to right, one band per branch.
 *
 * Leaves take the next row down; a goal with sub-goals sits level with the middle of them, so a
 * branch reads as a path that forks and comes back to its trunk. A collapsed goal hides its
 * subtree and keeps a count. Pure: the map asks for positions and draws them.
 */

import { canvasBounds, connectionCurve } from './goalsCanvasModel.js';

export const COL = 280;    // aligned columns, with room for labels and connection gutters
export const ROW = 160;    // consistent sibling spacing; parents center over their children
export const BAND_GAP = 160;
export const PAD = 100;

export function layout(plan) {
  const nodes = [];
  const edges = [];
  const bands = [];
  let row = 0;
  let maxDepth = 0;

  const place = (node, depth, band) => {
    maxDepth = Math.max(maxDepth, depth);
    const kids = node.collapsed ? [] : node.children || [];
    let y;
    if (!kids.length) {
      y = row * ROW;
      row += 1;
    } else {
      const ys = kids.map((child) => place(child, depth + 1, band));
      y = (ys[0] + ys[ys.length - 1]) / 2;
      for (const child of kids) edges.push({ from: node.id, to: child.id });
    }
    nodes.push({ id: node.id, node, depth, band, x: depth * COL, y, hidden: node.collapsed ? count(node) : 0 });
    return y;
  };

  (plan?.children || []).forEach((branch, i) => {
    const top = row * ROW + i * BAND_GAP;
    const first = row;
    place(branch, 0, i);
    bands.push({ id: branch.id, index: i, y0: top, rows: row - first });
  });

  // Rows were counted without the gaps between bands; push each band down by its gaps.
  const offset = new Map(bands.map((b) => [b.index, b.index * BAND_GAP]));
  for (const n of nodes) { n.x += PAD; n.y += PAD + offset.get(n.band); }
  for (const b of bands) { b.y0 += PAD - ROW / 2; b.y1 = b.y0 + b.rows * ROW; }

  for (const n of nodes) {
    const p = plan?.canvas?.positions?.[n.id];
    if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) { n.x = p.x; n.y = p.y; }
  }
  const bounds = canvasBounds(nodes, plan?.canvas);
  const at = new Map(nodes.map((n) => [n.id, n]));
  for (const e of edges) e.d = connectionCurve(at.get(e.from), at.get(e.to));
  return {
    nodes, edges, bands, bounds,
    width: maxDepth * COL + PAD * 2 + 120,
    height: row * ROW + Math.max(0, bands.length - 1) * BAND_GAP + PAD * 2 - ROW / 2,
  };
}

/** A soft S from a goal's right side to its sub-goal's left. */
export function curve(a, b, r = 24) {
  const x1 = a.x + r;
  const x2 = b.x - r;
  const mid = (x1 + x2) / 2;
  return `M${x1} ${a.y} C${mid} ${a.y} ${mid} ${b.y} ${x2} ${b.y}`;
}

function count(node) {
  let n = 0;
  for (const child of node.children || []) n += 1 + count(child);
  return n;
}
