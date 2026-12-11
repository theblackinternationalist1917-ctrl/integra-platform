/* Fixed adapters for bundled libraries. Models never supply library code or renderer options. */
import { compile } from './courseFormula.js';
import { musicAbc } from './courseSpecialistSpec.js';
let sequence = 0, musicLoading;
function musicLibrary() {
  return musicLoading ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('../vendor/course-libraries/abcjs/abcjs-basic-min.js', import.meta.url).href;
    script.onload = () => resolve(window.ABCJS); script.onerror = () => reject(new Error('Music library unavailable'));
    document.head.append(script);
  });
}
function finish(svg, alt) {
  svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', alt);
  for (const n of [svg, ...svg.querySelectorAll('*')]) {
    if (['script', 'foreignObject', 'image', 'a'].includes(n.localName)) { n.remove(); continue; }
    for (const a of [...n.attributes]) {
      if (/^on/i.test(a.name) || /(?:href|src)$/i.test(a.name) && !a.value.startsWith('#')) n.removeAttribute(a.name);
      else if (['stroke', 'fill', 'stop-color'].includes(a.name)) {
        if (['#940302', '#c8102e'].includes(a.value.toLowerCase())) n.setAttribute(a.name, 'var(--accent)');
        else if (['#000', '#000000', 'black', '#333333', '#333', '#555555', '#555'].includes(a.value.toLowerCase())) n.setAttribute(a.name, 'var(--heading)');
        else if (['#666', '#666666', '#808080', '#c0c0c0'].includes(a.value.toLowerCase())) n.setAttribute(a.name, 'var(--muted)');
      }
    }
  }
  svg.style.maxWidth = '100%'; svg.style.height = 'auto'; svg.style.overflow = 'visible';
  const texts = [...svg.querySelectorAll('text')].filter(text => !text.closest('defs, mask'));
  texts.forEach(text => { text.style.fontFamily = 'var(--font-ui)'; });
  // Axis labels can extend beyond a library's plot viewport. Include their live glyph bounds.
  if (texts.length && svg.isConnected) {
    const view = svg.viewBox.baseVal, root = svg.getScreenCTM();
    if (root && view.width && view.height) {
      let left = view.x, top = view.y, right = left+view.width, bottom = top+view.height;
      for (const text of texts) {
        const box = text.getBBox(), matrix = root.inverse().multiply(text.getScreenCTM());
        for (const [x,y] of [[box.x,box.y],[box.x+box.width,box.y],[box.x,box.y+box.height],[box.x+box.width,box.y+box.height]]) {
          const point = new DOMPoint(x,y).matrixTransform(matrix);
          left = Math.min(left,point.x); top = Math.min(top,point.y); right = Math.max(right,point.x); bottom = Math.max(bottom,point.y);
        }
      }
      svg.setAttribute('viewBox', `${left-12} ${top-12} ${right-left+24} ${bottom-top+24}`);
    }
  }
}
async function geometry(host, spec) {
  const { default: JXG } = await import('../vendor/course-libraries/jsxgraph/jsxgraphcore.mjs');
  const scratch = document.createElement('div'); scratch.id = `course-board-${++sequence}`;
  Object.assign(scratch.style, { position: 'absolute', left: '-10000px', width: '720px', height: '440px', visibility: 'hidden' });
  document.body.append(scratch);
  let board;
  try {
    const coords = spec.kind === 'geometry' ? spec.points.map(p => [p.x, p.y]) : [];
    let samples;
    if (spec.kind === 'function') {
      const fn = compile(spec.expression, ['x']);
      samples = Array.from({ length: 501 }, (_, i) => {
        const x = spec.domain[0] + i * (spec.domain[1] - spec.domain[0]) / 500;
        const y = fn.at({ x }); return [x, Math.abs(y) <= 1000000 ? y : NaN];
      });
      coords.push(...samples.filter(p => Number.isFinite(p[1])));
      if (coords.length < 2) throw new Error('The function has no finite curve in this domain');
    } else for (const c of spec.circles) {
      const p = spec.points.find(p => p.id === c.center), q = spec.points.find(p => p.id === c.through), r = Math.hypot(p.x-q.x, p.y-q.y);
      coords.push([p.x-r, p.y-r], [p.x+r, p.y+r]);
    }
    const xs = coords.map(p => p[0]), ys = coords.map(p => p[1]);
    const loX = Math.min(...xs), hiX = Math.max(...xs), loY = Math.min(...ys), hiY = Math.max(...ys);
    const dx = Math.max(1, hiX-loX)*.18, dy = Math.max(1, hiY-loY)*.22;
    board = JXG.JSXGraph.initBoard(scratch.id, { boundingbox: [loX-dx, hiY+dy, hiX+dx, loY-dy],
      renderer: 'svg', axis: spec.kind === 'function', keepaspectratio: spec.kind === 'geometry',
      showCopyright: false, showNavigation: false, pan: { enabled: false }, zoom: { enabled: false },
      keyboard: { enabled: false }, resize: { enabled: false }, text: { display: 'internal', parse: false } });
    const opts = { fixed: true, highlight: false, strokeColor: '#940302', strokeWidth: 2 };
    if (samples) {
      // Avoid joining opposite sides of a pole with an invented vertical segment.
      const span = Math.max(1, hiY-loY);
      for (let i = 1; i < samples.length; i++) if (Math.abs(samples[i][1]-samples[i-1][1]) > span*.6) samples[i] = [samples[i][0], NaN];
      board.create('curve', [samples.map(p => p[0]), samples.map(p => p[1])], opts);
    } else {
      const points = new Map(spec.points.map(p => [p.id, board.create('point', [p.x, p.y], { ...opts,
        name: p.label, size: 2, fillColor: '#940302', label: { display: 'internal', parse: false, fontSize: 16, strokeColor: '#333333' } })]));
      for (const s of spec.segments) board.create('segment', [points.get(s.from), points.get(s.to)], opts);
      for (const c of spec.circles) board.create('circle', [points.get(c.center), points.get(c.through)], opts);
    }
    board.fullUpdate();
    const svg = scratch.querySelector('svg').cloneNode(true); svg.setAttribute('viewBox', '0 0 720 440');
    host.replaceChildren(svg); finish(svg, spec.alt);
  } finally { if (board) JXG.JSXGraph.freeBoard(board); scratch.remove(); }
}
export function drawSpecialist(host, spec) {
  const draw = async () => {
    await document.fonts.ready;
    if (!host.isConnected) return;
    if (spec.library === 'jsxgraph') await geometry(host, spec);
    if (spec.library === 'smiles-drawer') {
      const { default: lib } = await import('../vendor/course-libraries/smiles-drawer/smiles-drawer.min.mjs');
      const tree = await new Promise((resolve, reject) => lib.parse(spec.smiles, resolve, reject));
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); host.replaceChildren(svg);
      new lib.SvgDrawer({ width: 640, height: 360, padding: 28, fontFamily: 'Lora',
        themes: { integra: { C: '#333333', O: '#940302', N: '#333333', F: '#333333', CL: '#333333', BR: '#333333', I: '#333333', P: '#333333', S: '#333333', B: '#333333', SI: '#333333', H: '#333333', BACKGROUND: 'transparent' } } }).draw(tree, svg, 'integra');
      finish(svg, spec.alt);
    }
    if (spec.library === 'abcjs') {
      const lib = await musicLibrary(), stage = document.createElement('div'); host.replaceChildren(stage);
      const tunes = lib.renderAbc(stage, musicAbc(spec), { responsive: 'resize', staffwidth: 560,
        paddingtop: 24, paddingbottom: 24, paddingleft: 20, paddingright: 20, foregroundColor: 'currentColor',
        add_classes: true, format: { titlefont: 'Lora 18', subtitlefont: 'Lora 16', gchordfont: 'Lora 14' } });
      if (!tunes.length || tunes.some(t => t.warnings?.length)) throw new Error('Music notation could not be read cleanly');
      stage.querySelectorAll('svg').forEach(svg => finish(svg, spec.alt));
    }
    host.dataset.library = spec.library;
  };
  draw().catch(() => { host.dataset.library = 'fallback'; host.replaceChildren();
    const note = document.createElement('p'); note.textContent = `Visual unavailable. ${spec.alt}`;
    const source = document.createElement('code'); source.textContent = spec.smiles || spec.expression || (spec.kind === 'music' ? musicAbc(spec) : JSON.stringify(spec.points));
    host.append(note, source);
  });
}
