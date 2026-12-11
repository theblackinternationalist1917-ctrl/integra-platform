/*
 * Maths: `$inline$` and `$$display$$`, typeset by KaTeX, with Obsidian's rules for what
 * counts — no space just inside the dollars, and a closing `$` not followed by a digit, so
 * "$5 and $10" stays prices. The source returns while the caret is in it.
 *
 * One difference: a formula that does not parse shows KaTeX's error in place, in the accent
 * colour, rather than rendering blank — a blank is a mistake you cannot see.
 *
 * A StateField because a display block spans lines, which only a field may replace.
 */

import { StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import katex from 'katex';
import { reading } from './livePreview.js';

const BLOCK = /\$\$([\s\S]+?)\$\$/g;
const INLINE = /(?<![\\$])\$(?![\s$])([^$\n]+?)(?<![\s\\])\$(?![$\d])/g;
const CODE = new Set(['FencedCode', 'CodeBlock', 'InlineCode', 'CodeText']);

class MathWidget extends WidgetType {
  constructor(tex, display) {
    super();
    this.tex = tex;
    this.display = display;
  }
  eq(other) {
    return other.tex === this.tex && other.display === this.display;
  }
  toDOM() {
    const el = document.createElement(this.display ? 'div' : 'span');
    el.className = this.display ? 'cm-math cm-math-display' : 'cm-math';
    katex.render(this.tex, el, { displayMode: this.display, throwOnError: false, errorColor: 'var(--accent)' });
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

/** Every formula in the note: `{ from, to, tex, display }`, none inside code. */
export function formulas(state) {
  const text = state.doc.toString();
  if (!text.includes('$')) return [];
  const tree = syntaxTree(state);
  const inCode = (at) => {
    for (let n = tree.resolveInner(at, 1); n; n = n.parent) if (CODE.has(n.name)) return true;
    return false;
  };
  const out = [];
  for (const m of text.matchAll(BLOCK)) {
    if (!inCode(m.index)) out.push({ from: m.index, to: m.index + m[0].length, tex: m[1].trim(), display: true });
  }
  // Display blocks are masked out first, so their `$$` never pairs up as two inline ones.
  let masked = text;
  for (const f of out) masked = masked.slice(0, f.from) + ' '.repeat(f.to - f.from) + masked.slice(f.to);
  for (const m of masked.matchAll(INLINE)) {
    if (!inCode(m.index)) out.push({ from: m.index, to: m.index + m[0].length, tex: m[1], display: false });
  }
  return out.sort((a, b) => a.from - b.from);
}

function build(state) {
  const read = state.facet(reading);
  const decos = [];
  for (const f of formulas(state)) {
    const touched = state.selection.ranges.some((r) => r.from <= f.to && r.to >= f.from);
    if (touched && !read) continue;
    const start = state.doc.lineAt(f.from);
    const end = state.doc.lineAt(f.to);
    // A block alone on its lines replaces them whole; anything else sits in the line.
    const whole = f.display && start.from === f.from && end.to === f.to;
    decos.push(Decoration.replace({ widget: new MathWidget(f.tex, f.display), block: whole }).range(f.from, f.to));
  }
  return Decoration.set(decos, true);
}

const field = StateField.define({
  create: build,
  update(deco, tr) {
    if (!tr.docChanged && !tr.selection && tr.startState.facet(reading) === tr.state.facet(reading)
      && syntaxTree(tr.startState) === syntaxTree(tr.state)) return deco;
    return build(tr.state);
  },
  provide: (f) => EditorView.decorations.from(f),
});

export function math() {
  return field;
}
