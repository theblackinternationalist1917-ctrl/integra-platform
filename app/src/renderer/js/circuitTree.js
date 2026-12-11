/* Circuit wiring follows the visible hierarchy: branches terminate at their last sibling,
   and the route to the open note follows its actual ancestor chain. All SVG is decorative. */
const NS = 'http://www.w3.org/2000/svg';
const nodeX = depth => 24 + depth * 12;
const busX = depth => depth ? nodeX(depth - 1) : 12;
let pixelRatio = 0, resolution = null, watchingScale = false;
let dividerSerial = 0;
const wiring = new WeakMap();
function pixelStroke() {
  if (!watchingScale) { window.addEventListener('resize', pixelStroke); watchingScale = true; }
  const ratio = window.devicePixelRatio || 1;
  if (ratio === pixelRatio) return;
  pixelRatio = ratio;
  document.documentElement.style.setProperty('--ct-stroke', `${1.5 / ratio}px`);
  resolution?.removeEventListener('change', pixelStroke);
  resolution = window.matchMedia(`(resolution: ${ratio}dppx)`);
  resolution.addEventListener('change', pixelStroke, { once: true });
}
function svgNode(tag, attrs) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

function fadedDivider(svg) {
  const id = `circuit-divider-${++dividerSerial}`;
  const defs = svgNode('defs', {});
  const gradient = svgNode('linearGradient', { id, gradientUnits: 'userSpaceOnUse', x1: 12, y1: 12, x2: '100%', y2: 12 });
  for (const [offset, opacity] of [['0%', 1], ['50%', 0.35], ['100%', 0]]) {
    gradient.append(svgNode('stop', { offset, 'stop-color': 'var(--ct-wire)', 'stop-opacity': opacity }));
  }
  defs.append(gradient); svg.append(defs);
  svg.append(svgNode('path', { d: 'M 12 0 V 24', class: 'ct-guide' }));
  svg.append(svgNode('line', { x1: 12, y1: 12, x2: '100%', y2: 12, stroke: `url(#${id})`, class: 'ct-divider-fade' }));
}

// A column is painted once, even when several ancestor routes share it.
function tracks(svg) {
  const columns = new Map(), paths = { guide: [], signal: [] };
  return {
    vertical(x, start, end, signal = false) {
      if (!columns.has(x)) columns.set(x, []);
      columns.get(x).push({ start, end, signal });
    },
    branch(d, signal = false) { paths[signal ? 'signal' : 'guide'].push(d); },
    draw() {
      for (const [x, runs] of columns) {
        const stops = [...new Set(runs.flatMap(r => [r.start, r.end]))].sort((a, b) => a - b);
        const merged = [];
        for (let i = 1; i < stops.length; i++) {
          const start = stops[i - 1], end = stops[i];
          const covering = runs.filter(r => r.start <= start && r.end >= end);
          if (!covering.length) continue;
          const signal = covering.some(r => r.signal), previous = merged.at(-1);
          if (previous?.signal === signal && previous.end === start) previous.end = end;
          else merged.push({ start, end, signal });
        }
        for (const run of merged) paths[run.signal ? 'signal' : 'guide'].push(`M ${x} ${run.start} V ${run.end}`);
      }
      for (const [kind, parts] of Object.entries(paths)) if (parts.length) svg.append(svgNode('path', { d: parts.join(' '), class: `ct-${kind}` }));
    },
  };
}

function wire(rows) {
  const depths = rows.map(row => Number(row.dataset.depth || 0));
  const last = [], future = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const depth = depths[i];
    while (future.length && future.at(-1) > depth) future.pop();
    last[i] = future.at(-1) !== depth;
    if (!last[i]) future.pop();
    future.push(depth);
  }
  const parents = [], chain = [];
  rows.forEach((row, i) => {
    chain.length = depths[i]; parents[i] = [...chain]; chain.push(i);
  });
  const signals = new Map(), routed = new Set();
  rows.forEach((row, i) => {
    if (row.dataset.active !== 'true') return;
    const route = [...parents[i], i]; route.forEach(index => routed.add(index));
    for (let n = 1; n < route.length; n++) {
      const parent = route[n - 1], child = route[n];
      for (let r = parent + 1; r < child; r++) {
        if (!signals.has(r)) signals.set(r, new Set());
        signals.get(r).add(nodeX(depths[parent]));
      }
    }
  });
  rows.forEach((row, i) => {
    const depth = depths[i], x = nodeX(depth), bus = busX(depth);
    const expanded = i + 1 < rows.length && depths[i + 1] > depth;
    const folder = ['dir', 'pin-group'].includes(row.dataset.kind);
    const signal = routed.has(i), collapsed = row.dataset.collapsed === 'true';
    const guides = parents[i].filter(ancestor => !last[ancestor]).map(ancestor => busX(depths[ancestor]));
    const liveColumns = [...(signals.get(i) || [])];
    const shape = `${depth}:${last[i]}:${expanded}:${folder}:${collapsed}:${signal}:${guides}:${liveColumns}`;
    // Selection only changes the old and new routes. Retain the rest of the SVGs and their animations.
    if (wiring.get(row) === shape) return;
    wiring.set(row, shape);
    row.querySelector('.circuit-wiring')?.remove();
    row.dataset.circuitLast = String(last[i]);
    row.dataset.circuitRoute = String(routed.has(i));
    const svg = svgNode('svg', { class: 'circuit-wiring', width: x + 12, height: 40,
      viewBox: `0 0 ${x + 12} 40`, 'aria-hidden': 'true' });
    const trace = tracks(svg);
    for (const column of guides) trace.vertical(column, 0, 40);
    if (!last[i]) trace.vertical(bus, 0, 40);
    trace.vertical(bus, 0, 13, signal);
    trace.branch(`M ${bus} 13 L ${bus + 7} 20 H ${x + 12}`, signal);
    if (expanded) trace.vertical(x, 20, 40, signal);
    for (const column of liveColumns) trace.vertical(column, 0, 40, true);
    trace.draw();
    svg.append(svgNode(folder ? 'rect' : 'circle', folder
      ? { x: x - 6, y: 14, width: 12, height: 12, rx: 2, class: 'ct-junction' }
      : { cx: x, cy: 20, r: 3.5, class: 'ct-junction' }));
    if (folder) svg.append(svgNode('polygon', { points: `${x - 3},18 ${x + 3},18 ${x},22`, class: 'ct-arrow',
      ...(collapsed ? { transform: `rotate(-90 ${x} 20)` } : {}) }));
    row.prepend(svg);
  });
}

export function circuitTree(elements) {
  if (document.documentElement.dataset.treeStyle !== 'circuit') return;
  // One physical pixel at the current display scale, shared by SVG and title borders.
  pixelStroke();
  const rows = elements.filter(element => element.classList.contains('row'));
  elements.forEach((element, index) => {
    const head = element.classList.contains('pin-head');
    if (head || element.classList.contains('pin-end')) {
      const attr = head ? 'circuitLinked' : 'circuitBridge';
      const linked = String(head ? rows.length > 0 : elements.slice(index + 1).some(next => next.classList.contains('row')));
      if (element.dataset[attr] === linked) return;
      element.dataset[attr] = linked;
      if (element.querySelector('.circuit-connector')) return;
      const svg = svgNode('svg', { class: 'circuit-wiring circuit-connector', width: '100%', height: head ? 40 : 24, 'aria-hidden': 'true' });
      if (head) svg.append(svgNode('path', { d: 'M 12 40 V 20 H 28', class: 'ct-guide' }));
      else fadedDivider(svg);
      svg.append(svgNode(head ? 'circle' : 'polygon', head
        ? { cx: 12, cy: 20, r: 2, class: 'ct-junction' }
        : { points: '12,9 15,12 12,15 9,12', class: 'ct-junction' }));
      element.prepend(svg);
    }
  });
  // Bookmarks and files are separate root branches on the same uninterrupted bus.
  wire(rows);
}
