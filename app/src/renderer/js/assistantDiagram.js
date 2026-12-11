/* A bounded relationship diagram using native SVG; the same response reflows with its panel. */
const NS = 'http://www.w3.org/2000/svg';
let sequence = 0;
const svgNode = (tag, attrs = {}, text) => {
  const el = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  if (text !== undefined) el.textContent = text;
  return el;
};
export function diagramData({ nodes, edges }) {
  if (!Array.isArray(nodes) || !nodes.length || nodes.length > 12 || !Array.isArray(edges) || edges.length > 24)
    throw new Error('This diagram could not be displayed.');
  const seen = new Set();
  for (const row of nodes) {
    if (!Array.isArray(row) || row.length !== 2 || row.some(v => typeof v !== 'string' || v.length > 120) || !row[0] || seen.has(row[0]))
      throw new Error('This diagram has an invalid node.');
    seen.add(row[0]);
  }
  for (const row of edges) {
    if (!Array.isArray(row) || row.length !== 3 || !seen.has(row[0]) || !seen.has(row[1]) || row[0] === row[1] || typeof row[2] !== 'string' || row[2].length > 80)
      throw new Error('This diagram has an invalid connection.');
  }
  return { nodes, edges };
}
export function diagramPositions(data, wide) {
  const levels = new Map(data.nodes.map(([id]) => [id, 0]));
  // Topological layers; cycles use an ordered layout so every node still has a stable position.
  let changed = false;
  for (let pass = 0; pass < data.nodes.length; pass++) {
    changed = false;
    for (const [from, to] of data.edges) if (levels.get(to) <= levels.get(from)) {
      levels.set(to, levels.get(from) + 1); changed = true;
    }
    if (!changed) break;
  }
  if (changed) data.nodes.forEach(([id], i) => levels.set(id, i));
  if (!wide) return new Map(data.nodes.map(([id], i) => [id, { x: 16, y: i * 130 + 16 }]));
  const totals = new Map(), counts = new Map(), offsets = new Map(), positions = new Map();
  for (const level of levels.values()) totals.set(level, (totals.get(level) || 0) + 1);
  let offset = 16;
  for (const level of [...totals.keys()].sort((a, b) => a - b)) {
    offsets.set(level, offset); offset += Math.ceil(totals.get(level) / 4) * 230 + 30;
  }
  for (const [id] of data.nodes) {
    const level = levels.get(id), index = counts.get(level) || 0; counts.set(level, index + 1);
    positions.set(id, { x: offsets.get(level) + Math.floor(index / 4) * 230, y: (index % 4) * 130 + 16 });
  }
  return positions;
}
function lines(text, limit = 23) {
  const result = [''];
  for (const word of text.split(/\s+/)) {
    const last = result.length - 1;
    if (result[last] && (result[last] + ' ' + word).length > limit) result.push(word);
    else result[last] += (result[last] ? ' ' : '') + word;
  }
  return result.slice(0, 4);
}
export function flowDiagram(props) {
  const data = diagramData(props), figure = document.createElement('figure'); figure.className = 'aui-diagram';
  const caption = document.createElement('figcaption'); caption.textContent = typeof props.title === 'string' ? props.title : 'Relationships';
  const svg = svgNode('svg', { role: 'img', 'aria-label': caption.textContent });
  const details = document.createElement('details'), summary = document.createElement('summary'), list = document.createElement('ul');
  summary.textContent = 'Read connections';
  const labels = new Map(data.nodes);
  for (const [from, to, label] of data.edges) {
    const item = document.createElement('li'); item.textContent = `${labels.get(from)} → ${labels.get(to)}${label ? ': ' + label : ''}`; list.append(item);
  }
  details.append(summary, list); figure.append(caption, svg, details);
  const markerId = `assistant-arrow-${++sequence}`;
  let previous;
  const paint = wide => {
    if (previous === wide) return; previous = wide;
    figure.dataset.orientation = wide ? 'horizontal' : 'vertical';
    const positions = diagramPositions(data, wide), rectWidth = 190, rectHeight = 90;
    svg.replaceChildren();
    const defs = svgNode('defs'), marker = svgNode('marker', { id: markerId, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' });
    marker.append(svgNode('path', { d: 'M 0 0 L 10 5 L 0 10 z' })); defs.append(marker); svg.append(defs);
    const edgeEls = [];
    data.edges.forEach(([from, to, label], idx) => {
      const a = positions.get(from), b = positions.get(to);
      const x1 = a.x + rectWidth, y1 = a.y + rectHeight / 2;
      const x2 = b.x + (wide ? 0 : rectWidth), y2 = b.y + rectHeight / 2;
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      const d = wide ? `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}` : `M ${x1} ${y1} C ${x1 + 70} ${y1}, ${x2 + 70} ${y2}, ${x2} ${y2}`;
      const path = svgNode('path', { d, pathLength: 100, class: 'aui-edge', 'marker-end': `url(#${markerId})` });
      path.style.animationDelay = `${Math.min(idx * 55, 420)}ms`;
      svg.append(path);
      edgeEls.push({ from, to, path });
      if (label && wide) svg.append(svgNode('text', { x: mx, y: my - 7, 'text-anchor': 'middle', class: 'aui-edge-label' }, label));
    });
    const nodeEls = new Map();
    const highlight = (activeId) => {
      if (!activeId) {
        for (const g of nodeEls.values()) g.classList.remove('is-lit', 'is-dim');
        for (const e of edgeEls) e.path.classList.remove('is-lit', 'is-dim');
        return;
      }
      const linked = new Set([activeId]);
      for (const e of edgeEls) {
        const hit = e.from === activeId || e.to === activeId;
        e.path.classList.toggle('is-lit', hit);
        e.path.classList.toggle('is-dim', !hit);
        if (hit) { linked.add(e.from); linked.add(e.to); }
      }
      for (const [nid, g] of nodeEls) {
        g.classList.toggle('is-lit', nid === activeId);
        g.classList.toggle('is-dim', !linked.has(nid));
      }
    };
    for (const [id, label] of data.nodes) {
      const { x, y } = positions.get(id), group = svgNode('g', { class: 'aui-node', tabindex: 0 });
      group.append(svgNode('title', {}, label));
      group.append(svgNode('rect', { x, y, width: rectWidth, height: rectHeight, rx: 5 }));
      const words = lines(label), text = svgNode('text', { x: x + rectWidth / 2, y: y + rectHeight / 2 - (words.length - 1) * 9 + 4, 'text-anchor': 'middle' });
      words.forEach((line, i) => text.append(svgNode('tspan', { x: x + rectWidth / 2, dy: i ? 18 : 0 }, line)));
      group.addEventListener('mouseenter', () => highlight(id));
      group.addEventListener('mouseleave', () => highlight(null));
      group.addEventListener('focus', () => highlight(id));
      group.addEventListener('blur', () => highlight(null));
      group.append(text); svg.append(group); nodeEls.set(id, group);
    }
    const boxes = [...positions.values()];
    const width = Math.max(...boxes.map(p => p.x)) + rectWidth + (wide ? 16 : 80);
    svg.style.minWidth = `${width * 0.75}px`;
    svg.setAttribute('viewBox', `0 0 ${width} ${Math.max(...boxes.map(p => p.y)) + rectHeight + 16}`);
  };
  paint(false);
  const observer = new ResizeObserver(entries => {
    if (!figure.isConnected) { observer.disconnect(); return; }
    paint(entries[0].contentRect.width >= 480);
  });
  observer.observe(figure);
  return figure;
}
