/*
 * Indentation guides: a hairline under each level of a nested list, as Obsidian draws them.
 *
 * The indentation itself is redrawn at a fixed step per level, taken from the list's
 * structure rather than from its whitespace — so a list indented with tabs and one indented
 * with two or four spaces look the same, and the guides land under the bullets they belong
 * to. Obsidian shows whatever the whitespace happens to be.
 */

import { Decoration, ViewPlugin, WidgetType } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';

class IndentWidget extends WidgetType {
  constructor(depth) { super(); this.depth = depth; }
  eq(other) { return other.depth === this.depth; }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-indent';
    el.style.setProperty('--depth', String(this.depth));
    el.setAttribute('aria-hidden', 'true');
    return el;
  }
}

function build(view) {
  const { state } = view;
  const decos = [];
  const seen = new Set();
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter(node) {
        if (node.name !== 'ListItem') return;
        let depth = -1;
        for (let n = node.node.parent; n; n = n.parent) if (n.name === 'BulletList' || n.name === 'OrderedList') depth += 1;
        const line = state.doc.lineAt(node.from);
        if (depth < 1 || seen.has(line.from)) return;
        seen.add(line.from);
        const ws = /^[ \t]*/.exec(line.text)[0].length;
        if (ws) decos.push(Decoration.replace({ widget: new IndentWidget(depth) }).range(line.from, line.from + ws));
      },
    });
  }
  return Decoration.set(decos, true);
}

export const indentGuides = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = build(view); }
  update(u) { if (u.docChanged || u.viewportChanged) this.decorations = build(u.view); }
}, { decorations: (p) => p.decorations });
