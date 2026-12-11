/* Portable educational visuals: bounded data, rendered by Integra, with no scripts or remote dependencies. */
import { str, num, list } from './courseFigureSpec.js';
import { SPECIALIST_KINDS, specialistSpec } from './courseSpecialistSpec.js';
import { animationSpec } from './courseAnimationSpec.js';
export { visualCatalog } from './courseVisualCatalog.js';
export const VISUAL_KINDS = ['diagram', 'comparison', 'chart', 'map', 'image', 'formula', ...SPECIALIST_KINDS, 'animation'];
export function visualSpec(raw, where = 'visual') {
  if (!raw || !VISUAL_KINDS.includes(raw.kind)) throw new Error(`${where}.kind must be ${VISUAL_KINDS.join(', ')}`);
  const text = (v, n, field, required = true) => str(v, n, `${where}.${field}`, { required });
  const base = { kind: raw.kind, title: text(raw.title, 120, 'title'),
    alt: text(raw.alt, 800, 'alt'), purpose: text(raw.purpose, 300, 'purpose'), caption: text(raw.caption, 500, 'caption', false) };
  if (raw.kind === 'animation') return animationSpec(raw,base,where);
  if (SPECIALIST_KINDS.includes(raw.kind)) return specialistSpec(raw, base, where);
  if (raw.kind === 'formula') return { ...base, library: 'katex', tex: text(raw.tex, 1600, 'tex') };
  if (raw.kind === 'diagram') {
    const nodes = list(raw.nodes, `${where}.nodes`, 2, 12).map((n, i) => ({
      id: text(n?.id, 24, `nodes[${i}].id`), label: text(n?.label, 100, `nodes[${i}].label`),
      detail: text(n?.detail, 200, `nodes[${i}].detail`, false) }));
    const ids = new Set(nodes.map(n => n.id));
    if (ids.size !== nodes.length) throw new Error(`${where}.nodes have duplicate ids`);
    const edges = list(raw.edges, `${where}.edges`, 1, 18).map((e, i) => {
      if (!ids.has(e?.from) || !ids.has(e?.to) || e.from === e.to) throw new Error(`${where}.edges[${i}] needs two different node ids`);
      return { from: e.from, to: e.to, label: text(e.label, 60, `edges[${i}].label`, false) };
    });
    if (raw.layout != null && !['flowchart', 'sequence', 'state'].includes(raw.layout)) throw new Error(`${where}.layout must be flowchart, sequence or state`);
    return { ...base, library: 'mermaid', layout: raw.layout || 'flowchart', nodes, edges };
  }
  if (raw.kind === 'comparison') {
    const columns = list(raw.columns, `${where}.columns`, 2, 4).map((c, i) => text(c, 80, `columns[${i}]`));
    const rows = list(raw.rows, `${where}.rows`, 1, 10).map((r, i) => ({
      label: text(r?.label, 100, `rows[${i}].label`),
      cells: list(r?.cells, `${where}.rows[${i}].cells`, columns.length, columns.length).map((c, j) => text(c, 300, `rows[${i}].cells[${j}]`)) }));
    return { ...base, columns, rows };
  }
  if (raw.kind === 'chart') {
    if (!['bar', 'line', 'scatter'].includes(raw.chart)) throw new Error(`${where}.chart must be bar, line or scatter`);
    const series = list(raw.series, `${where}.series`, 1, 3).map((s, i) => ({
      label: text(s?.label, 80, `series[${i}].label`),
      values: list(s?.values, `${where}.series[${i}].values`, 2, 20).map((p, j) => ({
        x: num(p?.x, `${where}.series[${i}].values[${j}].x`), y: num(p?.y, `${where}.series[${i}].values[${j}].y`),
        label: text(p?.label, 60, `series[${i}].values[${j}].label`, false) })) }));
    return { ...base, chart: raw.chart, xLabel: text(raw.xLabel, 80, 'xLabel'), yLabel: text(raw.yLabel, 80, 'yLabel'),
      dataNote: text(raw.dataNote, 300, 'dataNote'), series };
  }
  if (raw.kind === 'map') {
    const places = list(raw.places, `${where}.places`, 2, 16).map((p, i) => ({
      label: text(p?.label, 80, `places[${i}].label`),
      lat: num(p?.lat, `${where}.places[${i}].lat`, { min: -90, max: 90 }),
      lon: num(p?.lon, `${where}.places[${i}].lon`, { min: -180, max: 180 }) }));
    return { ...base, places, dataNote: text(raw.dataNote, 300, 'dataNote') };
  }
  // Images travel in the course. No links, filesystem paths, SVG, or executable payloads.
  if (typeof raw.data !== 'string' || raw.data.length > 950000 || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(raw.data))
    throw new Error(`${where}.data must be an embedded PNG, JPEG or WebP under 700 KB`);
  const prefix = raw.data.split(',')[1];
  if (!(raw.data.startsWith('data:image/png;') && prefix.startsWith('iVBORw0KGgo')
    || raw.data.startsWith('data:image/jpeg;') && prefix.startsWith('/9j/')
    || raw.data.startsWith('data:image/webp;') && prefix.startsWith('UklGR')))
    throw new Error(`${where}.data does not match its image type`);
  return { ...base, data: raw.data, attribution: text(raw.attribution, 400, 'attribution', false) };
}
