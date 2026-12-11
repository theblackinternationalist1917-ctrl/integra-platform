/*
 * Diagrams: a ```mermaid code block renders as its diagram while the caret is elsewhere.
 *
 * Mermaid is 5 MB, so it is loaded the first time a note actually has a diagram, never at
 * start-up. Diagrams are drawn in the app's own colours — ink lines, a faint panel, crimson
 * for emphasis — read from the theme when drawn, rather than Mermaid's pastel default, and
 * a diagram with a mistake in it shows the error where the diagram would be.
 *
 * A StateField: the block spans lines.
 */

import { StateField, StateEffect } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { reading } from './livePreview.js';
import { blockWidget } from './blockWidget.js';

let loading = null;
let counter = 0;

/*
 * A drawn diagram is kept, keyed by what the drawing depends on.
 *
 * CodeMirror rebuilds a block widget's DOM whenever it measures the whole content again — a
 * zoom, a font change, a change of wrapping — so a widget that starts its render over is a
 * *placeholder* of a different height for as long as the render takes. The lines below it move
 * by the diagram's height in that window, and a click aimed at one of them lands a line or two
 * away, which is exactly the bug this widget was measured for. Handing the finished drawing
 * back at once means a rebuilt widget is never the wrong height, and a zoom no longer re-renders
 * every diagram on screen.
 */
const drawings = new Map();
const KEPT = 24;

const copy = (nodes) => nodes.map((node) => node.cloneNode(true));
function keep(key, nodes) {
  drawings.delete(key);
  drawings.set(key, nodes);
  if (drawings.size > KEPT) drawings.delete(drawings.keys().next().value);
}

/**
 * A CSS custom property as `#rrggbb`, which is what Mermaid can parse. The theme mixes some
 * colours in oklab, and the browser reports those as `oklab(…)`; painting one pixel with it
 * and reading the pixel back converts any colour the browser understands.
 */
const canvas = document.createElement('canvas');
canvas.width = 1;
canvas.height = 1;
function resolved(name, fallback, within) {
  const probe = document.createElement('span');
  probe.style.color = `var(${name}, ${fallback})`;
  // Inside the page, not on <body>: the page re-points the colour tokens for its own ground.
  within.append(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = value;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

async function mermaid(within) {
  loading ??= import('../vendor/mermaid/mermaid.esm.min.mjs').then((m) => m.default);
  const lib = await loading;
  const dark = document.documentElement.getAttribute('data-palette') === 'dark';
  lib.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-ui') || 'system-ui',
    themeVariables: {
      darkMode: dark,
      background: 'transparent',
      primaryColor: dark ? '#17171a' : '#ebebe8',
      primaryTextColor: resolved('--heading', '#111', within),
      primaryBorderColor: resolved('--muted', '#777', within),
      secondaryColor: dark ? '#121215' : '#f0f0ed',
      tertiaryColor: 'transparent',
      lineColor: resolved('--muted', '#777', within),
      textColor: resolved('--text', '#222', within),
      noteBkgColor: dark ? '#1f1f22' : '#ffffff',
      noteBorderColor: '#c8102e',
      noteTextColor: resolved('--text', '#222', within),
      activationBorderColor: '#c8102e',
      edgeLabelBackground: dark ? '#0b0b0c' : '#f4f4f2',
    },
  });
  return lib;
}

class DiagramWidget extends WidgetType {
  constructor(code, palette) {
    super();
    this.code = code;
    this.palette = palette;
  }
  eq(other) {
    return other.code === this.code && other.palette === this.palette;
  }
  toDOM(view) {
    const box = document.createElement('div');
    box.className = 'cm-diagram';
    const key = `${this.palette}\u0000${this.code}`;
    const drawn = drawings.get(key);
    if (drawn) {
      box.append(...copy(drawn));
      return blockWidget(box);
    }
    box.textContent = 'Drawing diagram…';
    mermaid(view.contentDOM)
      .then((lib) => lib.render(`integra-diagram-${(counter += 1)}`, this.code))
      .then(({ svg }) => {
        // Parsed, not assigned as HTML: Mermaid has sanitised it, and our rule is no innerHTML.
        const doc = new DOMParser().parseFromString(`<body>${svg}</body>`, 'text/html');
        const nodes = [...doc.body.childNodes];
        keep(key, nodes);
        box.replaceChildren(...copy(nodes));
      })
      .catch((err) => {
        box.classList.add('is-error');
        box.textContent = `Diagram error: ${String(err?.message || err).split('\n')[0]}`;
      })
      .finally(() => view.requestMeasure());
    return blockWidget(box);
  }
  ignoreEvent() {
    return false;
  }
}

function build(state) {
  const read = state.facet(reading);
  const palette = document.documentElement.getAttribute('data-palette') || 'paper';
  const decos = [];
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name !== 'FencedCode') return;
      const info = node.node.getChild('CodeInfo');
      if (!info || state.sliceDoc(info.from, info.to).trim().toLowerCase() !== 'mermaid') return false;
      const first = state.doc.lineAt(node.from);
      const last = state.doc.lineAt(node.to);
      if (!read && state.selection.ranges.some((r) => r.from <= last.to && r.to >= first.from)) return false;
      // The closing fence may be missing while a diagram is being written.
      const closed = last.number > first.number && /^\s*(```|~~~)/.test(last.text);
      const end = closed ? last.number - 1 : last.number;
      const code = end > first.number ? state.sliceDoc(state.doc.line(first.number + 1).from, state.doc.line(end).to) : '';
      decos.push(Decoration.replace({ widget: new DiagramWidget(code, palette), block: true }).range(first.from, last.to));
      return false;
    },
  });
  return Decoration.set(decos);
}

/** The theme changed: every diagram is drawn again in the new colours. */
const repaint = StateEffect.define();

const field = StateField.define({
  create: build,
  update(deco, tr) {
    if (tr.effects.some((e) => e.is(repaint))) return build(tr.state);
    if (!tr.docChanged && !tr.selection && tr.startState.facet(reading) === tr.state.facet(reading)
      && syntaxTree(tr.startState) === syntaxTree(tr.state)) return deco;
    return build(tr.state);
  },
  provide: (f) => EditorView.decorations.from(f),
});

/*
 * Watches the page's theme. A diagram's colours are baked into its SVG when it is drawn, so
 * switching between paper and dark has to redraw it — at once, not on the next keystroke.
 * The palette is part of each widget's identity, so the rebuild replaces every diagram.
 */
const themeWatch = ViewPlugin.fromClass(class {
  constructor(view) {
    this.observer = new MutationObserver(() => view.dispatch({ effects: repaint.of(null) }));
    this.observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-palette'] });
  }
  destroy() {
    this.observer.disconnect();
  }
});

export function diagrams() {
  return [field, themeWatch];
}
