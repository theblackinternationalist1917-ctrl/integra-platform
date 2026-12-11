/* Checked adapters for bundled open-source libraries. Models supply data, never imports or code. */
let loading;
let tail = Promise.resolve(), sequence = 0;
const plain = text => String(text || '').replace(/[<>"\\|;{}\r\n]/g, ' ').trim();
function integraTheme(svg) {
  const scope = `#${svg.id}`, style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  // Keep library geometry, but inherit the same live palette as the surrounding course.
  style.textContent = `
    ${scope}, ${scope} .label, ${scope} text { font-family: var(--font-ui); }
    ${scope} text, ${scope} .label text, ${scope} .messageText, ${scope} .state-title,
    ${scope} .actor text, ${scope} text.actor { fill: var(--heading); stroke: none; }
    ${scope} .node rect, ${scope} .node circle, ${scope} .node ellipse,
    ${scope} .node polygon, ${scope} rect.actor, ${scope} .statediagram-state rect {
      fill: var(--g-card, var(--panel)); stroke: var(--divider-strong); stroke-width: 1px;
    }
    ${scope} .node rect, ${scope} rect.actor, ${scope} .statediagram-state rect.basic { rx: 6px; ry: 6px; }
    ${scope} .edgeLabel rect, ${scope} .edgeLabel .label rect {
      fill: var(--g-card, var(--panel)); stroke: var(--divider-strong); stroke-width: 1px;
      opacity: 1; rx: 6px; ry: 6px;
    }
    ${scope} .flowchart-link, ${scope} .transition, ${scope} .messageLine0,
    ${scope} .messageLine1, ${scope} .actor-line { stroke: var(--muted); }
    ${scope} .marker, ${scope} marker path, ${scope} .arrowheadPath {
      fill: var(--accent); stroke: var(--accent);
    }
    ${scope} .cluster rect, ${scope} .note, ${scope} .labelBox {
      fill: var(--panel); stroke: var(--divider-strong);
    }
    ${scope} .noteText, ${scope} .labelText, ${scope} .cluster-label text { fill: var(--editor); }
  `;
  svg.append(style);
}
export function mermaidSource(spec) {
  const ids = new Map(spec.nodes.map((n, i) => [n.id, `N${i}`]));
  if (spec.layout === 'sequence') return ['sequenceDiagram',
    ...spec.nodes.map(n => `participant ${ids.get(n.id)} as ${plain(n.label)}`),
    ...spec.edges.map(e => `${ids.get(e.from)}->>${ids.get(e.to)}: ${plain(e.label) || 'interacts'}`)].join('\n');
  if (spec.layout === 'state') return ['stateDiagram-v2',
    ...spec.nodes.map(n => `state "${plain(n.label)}" as ${ids.get(n.id)}`),
    ...spec.edges.map(e => `${ids.get(e.from)} --> ${ids.get(e.to)}: ${plain(e.label) || 'transitions'}`)].join('\n');
  return ['flowchart TD', ...spec.nodes.map(n => `${ids.get(n.id)}["${plain(n.label)}"]`),
    ...spec.edges.map(e => `${ids.get(e.from)} -->|"${plain(e.label) || 'relates'}"| ${ids.get(e.to)}`)].join('\n');
}
export function drawLibraryDiagram(host, spec) {
  if ([...spec.nodes.map(n => n.label), ...spec.edges.map(e => e.label)].some(text => /[<>"\\|;{}\r\n]/.test(text))) {
    host.dataset.library = 'fallback'; return; // preserve literal labels in the data drawing
  }
  const code = mermaidSource(spec);
  const work = async () => {
    loading ??= import('../vendor/mermaid/mermaid.esm.min.mjs').then(m => m.default);
    const lib = await loading;
    await document.fonts.ready;
    lib.initialize({ startOnLoad: false, securityLevel: 'strict', htmlLabels: false, flowchart: { htmlLabels: false },
      theme: 'base', themeVariables: { fontFamily: getComputedStyle(host).fontFamily, fontSize: '16px' },
      look: 'classic', maxTextSize: 12000, maxEdges: 30, suppressErrorRendering: true });
    const { svg } = await lib.render(`course-diagram-${++sequence}`, code);
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    if (doc.querySelector('parsererror')) throw new Error('Diagram could not be drawn');
    const node = doc.documentElement;
    node.setAttribute('role', 'img'); node.setAttribute('aria-label', spec.alt);
    // Defence in depth around the library's strict renderer; no externally loaded SVG resources.
    for (const n of [node, ...node.querySelectorAll('*')]) {
      if (['script', 'foreignObject', 'iframe', 'image', 'a'].includes(n.localName)) { n.remove(); continue; }
      for (const a of [...n.attributes]) if (/^on/i.test(a.name) || /(?:href|src)$/i.test(a.name)
        && !a.value.startsWith('#') || /url\(\s*['"]?(?!#)/i.test(a.value)) n.removeAttribute(a.name);
    }
    for (const filter of node.querySelectorAll('filter')) {
      filter.setAttribute('x', '-50%'); filter.setAttribute('y', '-50%');
      filter.setAttribute('width', '200%'); filter.setAttribute('height', '200%');
    }
    const drawn = document.importNode(node, true);
    integraTheme(drawn);
    host.replaceChildren(drawn);
    await document.fonts.ready;
    // Opaque, matching boxes hide connectors without cutting through the glyphs.
    const labels = [...drawn.querySelectorAll('.edgeLabel text')];
    const labelWidth = Math.max(0, ...labels.map(text => text.getBBox().width)) + 24;
    for (const text of labels) {
      const plate = [...text.parentElement.children].find(n => n.localName === 'rect');
      if (!plate) continue;
      const ink = text.getBBox();
      plate.setAttribute('x', ink.x + (ink.width - labelWidth) / 2); plate.setAttribute('y', ink.y - 9);
      plate.setAttribute('width', labelWidth); plate.setAttribute('height', ink.height + 18);
      plate.style.opacity = '1'; plate.style.fillOpacity = '1';
      // State diagrams add a more specific yellow .label rule; pin the shared tokens here.
      plate.style.fill = 'var(--g-card, var(--panel))'; plate.style.stroke = 'var(--divider-strong)';
      plate.style.strokeWidth = '1px'; plate.style.rx = '6px'; plate.style.ry = '6px';
    }
    // Library bounds can exclude filter extents. Pad the union of its viewBox and live ink bounds.
    const view = drawn.viewBox.baseVal, box = drawn.getBBox(), pad = 20;
    const x = Math.min(view.x, box.x) - pad, y = Math.min(view.y, box.y) - pad;
    const width = Math.max(view.x + view.width, box.x + box.width) - x + pad;
    const height = Math.max(view.y + view.height, box.y + box.height) - y + pad;
    drawn.setAttribute('viewBox', `${x} ${y} ${width} ${height}`);
    drawn.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    drawn.style.width = `${width}px`; drawn.style.maxWidth = '100%'; drawn.style.height = 'auto';
    host.dataset.library = 'mermaid';
  };
  const run = tail.catch(() => {}).then(work); tail = run.catch(() => {});
  // A library failure leaves the existing data drawing readable instead of a blank lesson.
  run.catch(() => { host.dataset.library = 'fallback'; });
}
