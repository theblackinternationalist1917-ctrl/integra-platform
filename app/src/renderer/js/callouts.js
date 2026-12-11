/*
 * Callouts: `> [!note] Title` renders as a tinted panel with an icon and a title.
 *
 * Obsidian's syntax and type names, so a vault moves between the two apps unchanged,
 * including the aliases (`tldr`, `faq`, `caution`…) and the fold markers: `[!tip]-` starts
 * folded and `[!tip]+` starts open. Two things differ on purpose:
 *
 *   - Folding is the editor's own fold, so a callout folds by the same arrow and the same
 *     ⌘⌥[ as a heading or a list, rather than being a second mechanism with its own rules.
 *   - The title line becomes source again when the caret enters it, like every other
 *     construct, instead of popping the whole callout into raw text on a click.
 */

import { Decoration, ViewPlugin, WidgetType } from '@codemirror/view';
import { syntaxTree, foldEffect, unfoldEffect, foldedRanges } from '@codemirror/language';
import { reading } from './livePreview.js';

/** `> [!type]± Title` on a blockquote's first line. */
const HEAD = /^(\s*>\s?)\[!([\w-]+)\]([+-]?)[ \t]*(.*)$/;

/** Every Obsidian type and alias, mapped to the group that decides its colour and icon. */
const GROUP = {
  note: 'note', abstract: 'abstract', summary: 'abstract', tldr: 'abstract', info: 'info',
  todo: 'todo', tip: 'tip', hint: 'tip', important: 'important', success: 'success', check: 'success',
  done: 'success', question: 'question', help: 'question', faq: 'question', warning: 'warning',
  caution: 'warning', attention: 'warning', failure: 'failure', fail: 'failure',
  missing: 'failure', danger: 'danger', error: 'danger', bug: 'bug', example: 'example',
  quote: 'quote', cite: 'quote',
};

/** Icons as path data, 24 grid at 1.6 stroke, like the rest of the app's icons. */
const ICONS = {
  note: ['M5 19h4l10-10-4-4L5 15z', 'M13.5 6.5l4 4'],
  abstract: ['M8 4h8v3H8z', 'M6 5.5H5v15h14v-15h-1', 'M8.5 12h7', 'M8.5 16h5'],
  info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 11v6', 'M12 7.5h.01'],
  todo: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M8 12l3 3 5-6'],
  tip: ['M9 18h6', 'M10 21h4', 'M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z'],
  important: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 7.5v6', 'M12 16.5h.01'],
  success: ['M5 12.5l4.5 4.5L19 7'],
  question: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M9.5 9.5a2.6 2.6 0 0 1 5 1c0 1.8-2.5 2.2-2.5 3.8', 'M12 17.5h.01'],
  warning: ['M12 4l9 16H3z', 'M12 10v4.5', 'M12 17.5h.01'],
  failure: ['M6 6l12 12', 'M18 6L6 18'],
  danger: ['M13 3L5 13.5h6.5L10.5 21 19 10.5h-6.5z'],
  bug: ['M8.5 9.5a3.5 3.5 0 0 1 7 0V15a3.5 3.5 0 0 1-7 0z', 'M12 11.5V18', 'M4 13h4.5', 'M15.5 13H20', 'M5 8l3.5 2', 'M19 8l-3.5 2', 'M5 19l3.5-2', 'M19 19l-3.5-2'],
  example: ['M9 7h11', 'M9 12h11', 'M9 17h11', 'M4.5 7h.01', 'M4.5 12h.01', 'M4.5 17h.01'],
  quote: ['M9 7H6a2 2 0 0 0-2 2v3h5V7z', 'M19 7h-3a2 2 0 0 0-2 2v3h5V7z', 'M4 12c0 3 1.5 4.5 4 5', 'M14 12c0 3 1.5 4.5 4 5'],
};

const SVG = 'http://www.w3.org/2000/svg';
function icon(paths, className) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

export const groupOf = (type) => GROUP[type.toLowerCase()] ?? 'note';

class TitleWidget extends WidgetType {
  constructor(type, title, foldable, folded) {
    super();
    Object.assign(this, { type, title, foldable, folded });
  }
  eq(o) {
    return o.type === this.type && o.title === this.title && o.foldable === this.foldable && o.folded === this.folded;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-callout-title';
    el.append(icon(ICONS[groupOf(this.type)], 'cm-callout-icon'));
    const text = document.createElement('span');
    text.textContent = this.title || this.type[0].toUpperCase() + this.type.slice(1).toLowerCase();
    el.append(text);
    if (this.foldable) {
      const chevron = document.createElement('span');
      chevron.className = `cm-callout-fold${this.folded ? ' is-folded' : ''}`;
      chevron.textContent = '›';
      chevron.title = this.folded ? 'Unfold' : 'Fold';
      el.append(chevron);
    }
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

/** The callouts in `ranges`: `{ from, to, headTo, type, fold, title }`. */
export function calloutsIn(state, ranges) {
  const out = [];
  for (const { from, to } of ranges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter(node) {
        if (node.name !== 'Blockquote') return;
        const first = state.doc.lineAt(node.from);
        const head = HEAD.exec(first.text);
        if (head) {
          out.push({ from: node.from, to: node.to, first, type: head[2], fold: head[3], title: head[4].trim(), mark: head[1].length });
        }
        return false; // a callout's own nested quotes are body, not callouts
      },
    });
  }
  return out;
}

function isFolded(state, from, to) {
  let found = false;
  foldedRanges(state).between(from, to, () => { found = true; });
  return found;
}

function build(view) {
  const { state } = view;
  const decos = [];
  for (const c of calloutsIn(state, view.visibleRanges)) {
    const group = groupOf(c.type);
    const last = state.doc.lineAt(c.to).number;
    // Folded, the title line is the whole panel, so it takes the bottom edge as well.
    const shut = c.first.number < last && isFolded(state, c.first.to, c.to);
    for (let n = c.first.number; n <= last; n += 1) {
      const line = state.doc.line(n);
      const bottom = n === last || (shut && n === c.first.number);
      const edge = `${n === c.first.number ? ' cm-callout-first' : ''}${bottom ? ' cm-callout-last' : ''}`;
      decos.push(Decoration.line({ class: `cm-callout cm-callout-${group}${edge}` }).range(line.from));
    }
    const caret = state.selection.ranges.some((r) => r.from <= c.first.to && r.to >= c.first.from);
    if (!caret || state.facet(reading)) {
      decos.push(Decoration.replace({
        widget: new TitleWidget(c.type, c.title, c.first.number < last, shut),
      // After the `> `, which live preview already hides: two replacements over the same
      // character make CodeMirror keep one, and with a fold beside it, it kept the wrong one.
      }).range(c.first.from + c.mark, c.first.to));
    }
  }
  return Decoration.set(decos, true);
}

/** Documents whose `[!x]-` callouts have been folded once, so a re-render never re-folds. */
const opened = new WeakSet();

export function callouts() {
  return ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.decorations = build(view);
        if (opened.has(view.state.doc)) return;
        opened.add(view.state.doc);
        // `[!x]-` starts folded. Dispatched after construction, which may not dispatch itself.
        const all = calloutsIn(view.state, [{ from: 0, to: view.state.doc.length }])
          .filter((c) => c.fold === '-' && c.to > c.first.to);
        if (all.length) {
          queueMicrotask(() => view.dispatch({ effects: all.map((c) => foldEffect.of({ from: c.first.to, to: c.to })) }));
        }
      }
      update(u) {
        const folds = u.transactions.some((tr) => tr.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect)));
        if (u.docChanged || u.selectionSet || u.viewportChanged || folds
          || u.startState.facet(reading) !== u.state.facet(reading)) {
          this.decorations = build(u.view);
        }
      }
    },
    {
      decorations: (p) => p.decorations,
      eventHandlers: {
        mousedown(event, view) {
          const chevron = event.target.closest?.('.cm-callout-fold');
          if (!chevron) return false;
          const at = view.posAtDOM(chevron);
          const c = calloutsIn(view.state, [{ from: at, to: Math.min(at + 1, view.state.doc.length) }])[0];
          if (!c) return false;
          const range = { from: c.first.to, to: c.to };
          view.dispatch({ effects: (isFolded(view.state, range.from, range.to) ? unfoldEffect : foldEffect).of(range) });
          return true;
        },
      },
    },
  );
}
