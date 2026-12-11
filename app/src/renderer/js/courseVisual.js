/* Subject-appropriate visuals with their own layouts, independent of the simulation plate style. */
import { el } from './goalsKit.js';
import { visualSpec } from './courseVisualSpec.js';
import { drawLibraryDiagram } from './courseLibraryVisual.js';
import katex from 'katex';
import { drawSpecialist } from './courseSpecialistVisual.js';
import { SPECIALIST_KINDS } from './courseSpecialistSpec.js';
import { animationPlayer } from './courseAnimation.js';
const players = new WeakMap();
export function stopVisuals(host) { for (const root of host.querySelectorAll('.cv')) { players.get(root)?.stop(); players.delete(root); } }
const NS = 'http://www.w3.org/2000/svg';
function svgNode(tag, attrs = {}, text) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (text != null) n.textContent = text;
  return n;
}
function wrapped(text, width) {
  const words = String(text).split(/\s+/).flatMap(word => word.match(new RegExp(`.{1,${width}}`, 'g')) || []), rows = []; let row = '';
  for (const word of words) { if (row && row.length + word.length > width) { rows.push(row); row = ''; } row += (row ? ' ' : '') + word; }
  if (row) rows.push(row);
  return rows;
}
function label(svg, x, y, text, width = 28, cls = '') {
  const n = svgNode('text', { x, y, 'text-anchor': 'middle', class: cls });
  const rows = wrapped(text, width);
  rows.forEach((r, i) => n.append(svgNode('tspan', { x, dy: i ? 15 : 0 }, r)));
  svg.append(n); return n;
}
function table(columns, rows) {
  const t = el('table', 'cv-table'), head = el('thead'), tr = el('tr');
  for (const c of columns) { const th = el('th', null, c); th.scope = 'col'; tr.append(th); }
  head.append(tr); t.append(head);
  const body = el('tbody');
  for (const values of rows) { const row = el('tr'); values.forEach((v, i) => { const cell = el(i ? 'td' : 'th', null, String(v)); if (!i) cell.scope = 'row'; row.append(cell); }); body.append(row); }
  t.append(body); return t;
}
export function courseVisual(raw) {
  const spec = visualSpec(raw), root = el('figure', `cv is-${spec.kind}`);
  root.append(el('h3', 'cv-title', spec.title));
  if (spec.kind === 'animation') {
    const player=animationPlayer(spec);root.append(player.el);players.set(root,player);
  }
  else if (SPECIALIST_KINDS.includes(spec.kind)) {
    const host = el('div', 'cv-specialist'); root.append(host); drawSpecialist(host, spec);
  }
  else if (spec.kind === 'image') { const img = el('img', 'cv-image'); img.src = spec.data; img.alt = spec.alt; root.append(img); }
  else if (spec.kind === 'formula') {
    const box = el('div', 'cv-formula'); box.setAttribute('aria-label', spec.alt);
    katex.render(spec.tex, box, { displayMode: true, throwOnError: false, trust: false, maxExpand: 200 }); root.append(box);
  }
  else if (spec.kind === 'comparison') root.append(table(['', ...spec.columns], spec.rows.map(r => [r.label, ...r.cells])));
  else {
    const svg = svgNode('svg', { viewBox: '0 0 640 360', role: 'img', 'aria-label': spec.alt });
    if (spec.kind === 'diagram') drawDiagram(svg, spec);
    if (spec.kind === 'chart') drawChart(svg, spec);
    if (spec.kind === 'map') drawMap(svg, spec);
    root.append(svg);
    if (spec.kind === 'diagram') {
      const diagram = el('div', 'cv-library'); diagram.append(svg); root.append(diagram); drawLibraryDiagram(diagram, spec);
      if (spec.nodes.some(n => n.detail)) root.append(table(['Element', 'Detail'], spec.nodes.filter(n => n.detail).map(n => [n.label, n.detail])));
    }
  }
  root.append(el('p', 'cv-purpose', spec.purpose));
  if (spec.caption) root.append(el('figcaption', 'cv-caption', spec.caption));
  if (spec.dataNote) root.append(el('p', 'cv-source', spec.dataNote));
  if (spec.attribution) root.append(el('p', 'cv-source', spec.attribution));
  if (spec.kind === 'chart' || spec.kind === 'map') {
    const details = el('details'); details.append(el('summary', null, 'View the data'));
    details.append(spec.kind === 'chart'
      ? table(['Series', spec.xLabel, spec.yLabel], spec.series.flatMap(s => s.values.map(p => [s.label, p.label || p.x, p.y])))
      : table(['Place', 'Latitude', 'Longitude'], spec.places.map(p => [p.label, p.lat, p.lon])));
    root.append(details);
  }
  return root;
}
function drawDiagram(svg, spec) {
  const columns = spec.nodes.length <= 4 ? 2 : 3, rows = Math.ceil(spec.nodes.length / columns);
  const height = Math.max(300, rows * 150);
  svg.setAttribute('viewBox', `0 0 640 ${height}`);
  const width = 640 / columns, position = new Map(spec.nodes.map((n, i) => [n.id, { x: width * (i % columns + .5), y: 65 + Math.floor(i / columns) * 150 }]));
  for (const edge of spec.edges) {
    const a = position.get(edge.from), b = position.get(edge.to);
    const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy), ux = dx / length, uy = dy / length;
    const start = { x: a.x + ux * 58, y: a.y + uy * 35 }, end = { x: b.x - ux * 62, y: b.y - uy * 38 };
    svg.append(svgNode('line', { x1: start.x, y1: start.y, x2: end.x, y2: end.y, class: 'cv-edge' }));
    svg.append(svgNode('path', { d: `M ${end.x - ux * 9 - uy * 5} ${end.y - uy * 9 + ux * 5} L ${end.x} ${end.y} L ${end.x - ux * 9 + uy * 5} ${end.y - uy * 9 - ux * 5}`, class: 'cv-edge' }));
    if (edge.label) label(svg, (a.x + b.x) / 2, (a.y + b.y) / 2 - 9, edge.label, 20, 'cv-edge-label');
  }
  for (const n of spec.nodes) {
    const p = position.get(n.id);
    svg.append(svgNode('rect', { x: p.x - width * .38, y: p.y - 36, width: width * .76, height: 76, rx: 8, class: 'cv-node' }));
    label(svg, p.x, p.y - 9, n.label, columns === 2 ? 26 : 19);
    if (n.detail) label(svg, p.x, p.y + 59, n.detail, columns === 2 ? 30 : 24, 'cv-detail');
  }
}
function drawChart(svg, spec) {
  const points = spec.series.flatMap(s => s.values), xs = points.map(p => p.x), ys = points.map(p => p.y);
  const xlo = Math.min(...xs), xhi = Math.max(...xs), ylo = Math.min(0, ...ys), yhi = Math.max(0, ...ys);
  const x = v => 105 + (v - xlo) / (xhi - xlo || 1) * 430, y = v => 285 - (v - ylo) / (yhi - ylo || 1) * 230;
  const extra = spec.series[0].values.length <= 8 ? Math.max(0, ...spec.series[0].values.map(p => wrapped(p.label || p.x, 12).length - 1)) * 15 : 0;
  svg.setAttribute('viewBox', `0 0 640 ${380 + extra}`);
  svg.append(svgNode('path', { d: 'M 65 40 V 285 H 590', class: 'cv-axis' }));
  for (let i = 0; i <= 4; i++) { const v = ylo + (yhi - ylo) * i / 4; label(svg, 33, y(v) + 4, Number(v.toPrecision(3)), 12, 'cv-tick'); }
  label(svg, 320, 340 + extra, spec.xLabel, 70); label(svg, 320, 20, spec.yLabel, 70);
  spec.series.forEach((series, i) => {
    const cls = `cv-series-${i}`;
    if (spec.chart === 'line') svg.append(svgNode('polyline', { points: series.values.map(p => `${x(p.x)},${y(p.y)}`).join(' '), class: `cv-line ${cls}` }));
    for (const p of series.values) {
      if (spec.chart === 'bar') {
        const w = Math.min(35, 360 / points.length);
        svg.append(svgNode('rect', { x: x(p.x) - w / 2 + (i - (spec.series.length - 1) / 2) * w, y: Math.min(y(0), y(p.y)), width: w, height: Math.max(1, Math.abs(y(p.y) - y(0))), class: cls }));
      } else svg.append(svgNode('circle', { cx: x(p.x), cy: y(p.y), r: 4, class: cls }));
      if (i === 0 && series.values.length <= 8) label(svg, x(p.x), 310, p.label || p.x, 12, 'cv-tick');
    }
    label(svg, 140 + i * 175, 365 + extra, series.label, 26, cls);
  });
}
function drawMap(svg, spec) {
  // Coordinate schematic, explicitly labelled: no invented coastlines or external tile server.
  const xs = spec.places.map(p => p.lon), ys = spec.places.map(p => p.lat);
  const loX = Math.min(...xs) - 2, hiX = Math.max(...xs) + 2, loY = Math.min(...ys) - 2, hiY = Math.max(...ys) + 2;
  const x = lon => 60 + (lon - loX) / (hiX - loX) * 510, y = lat => 295 - (lat - loY) / (hiY - loY) * 235;
  for (let i = 0; i <= 4; i++) {
    const lon = loX + (hiX - loX) * i / 4, lat = loY + (hiY - loY) * i / 4;
    svg.append(svgNode('line', { x1: x(lon), y1: 50, x2: x(lon), y2: 295, class: 'cv-grid' }), svgNode('line', { x1: 60, y1: y(lat), x2: 570, y2: y(lat), class: 'cv-grid' }));
    label(svg, x(lon), 320, lon.toFixed(1) + '°', 10, 'cv-tick'); label(svg, 27, y(lat), lat.toFixed(1) + '°', 10, 'cv-tick');
  }
  for (const [i, p] of spec.places.entries()) {
    svg.append(svgNode('circle', { cx: x(p.lon), cy: y(p.lat), r: 5, class: 'cv-series-0' }));
    const lines = wrapped(p.label, 24).length;
    const above = y(p.lat) > 220, py = above ? y(p.lat) - 12 - (lines - 1) * 15 : y(p.lat) + (i % 2 ? 22 : -12);
    label(svg, Math.max(95, Math.min(545, x(p.lon))), Math.max(42, py), p.label, 24);
  }
  label(svg, 320, 22, 'Coordinate map · north ↑ · east →', 60);
}
