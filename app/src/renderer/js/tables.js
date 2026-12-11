/*
 * Tables: a GFM table renders as a table while the caret is elsewhere, and turns back into
 * its pipes when the caret goes in.
 *
 * Better than Obsidian's in one respect that matters when editing: clicking a cell puts the
 * caret in *that cell's* source, at the point you clicked, rather than at the top of the
 * table — so fixing a number in row nine is one click, not a hunt through pipes.
 *
 * A StateField, not a view plugin: a table spans lines, and only a field may replace lines.
 */

import { StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { reading } from './livePreview.js';
import { inlineNodes } from './inline.js';
import { follow } from './links.js';
import { blockWidget } from './blockWidget.js';

/** A row's cells with their source offsets, pipes inside code spans and `\|` left alone. */
export function splitRow(text, offset = 0) {
  const cells = [];
  let start = 0;
  let code = false;
  for (let i = 0; i <= text.length; i += 1) {
    const ch = text[i];
    if (ch === '`') code = !code;
    if (i === text.length || (ch === '|' && !code && text[i - 1] !== '\\')) {
      cells.push({ from: offset + start, raw: text.slice(start, i) });
      start = i + 1;
    }
  }
  // A leading or trailing pipe bounds the row; it does not open an empty cell.
  if (cells.length && cells[0].raw.trim() === '' && text.trimStart().startsWith('|')) cells.shift();
  if (cells.length && cells.at(-1).raw.trim() === '' && text.trimEnd().endsWith('|')) cells.pop();
  return cells.map(({ from, raw }) => {
    const lead = raw.length - raw.trimStart().length;
    return { from: from + lead, text: raw.trim().replace(/\\\|/g, '|') };
  });
}

/** `:--`, `:-:`, `--:` -> the column's alignment. */
const alignOf = (cell) => (/^:-+:$/.test(cell) ? 'center' : /-+:$/.test(cell) ? 'right' : /^:-+/.test(cell) ? 'left' : '');

class TableWidget extends WidgetType {
  constructor(rows, align, source) {
    super();
    Object.assign(this, { rows, align, source });
  }
  eq(other) {
    return other.source === this.source && other.rows[0]?.[0]?.from === this.rows[0]?.[0]?.from;
  }
  toDOM() {
    const wrap = document.createElement('div');
    wrap.className = 'cm-table-wrap';
    const table = document.createElement('table');
    table.className = 'cm-table';
    this.rows.forEach((row, r) => {
      const tr = document.createElement('tr');
      row.forEach((cell, c) => {
        const td = document.createElement(r === 0 ? 'th' : 'td');
        if (this.align[c]) td.style.textAlign = this.align[c];
        td.dataset.pos = String(cell.from);
        td.dataset.len = String(cell.text.length);
        td.append(...inlineNodes(cell.text));
        tr.append(td);
      });
      (r === 0 ? (table.tHead ?? table.createTHead()) : (table.tBodies[0] ?? table.createTBody())).append(tr);
    });
    wrap.append(table);
    return blockWidget(wrap);
  }
  ignoreEvent() {
    return false;
  }
}

function build(state) {
  const read = state.facet(reading);
  const decos = [];
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name !== 'Table') return;
      const first = state.doc.lineAt(node.from);
      const last = state.doc.lineAt(node.to);
      const inside = state.selection.ranges.some((r) => r.from <= last.to && r.to >= first.from);
      if (inside && !read) return false;
      const lines = [];
      for (let n = first.number; n <= last.number; n += 1) lines.push(state.doc.line(n));
      if (lines.length < 2) return false;
      const align = splitRow(lines[1].text).map((c) => alignOf(c.text));
      const rows = [lines[0], ...lines.slice(2)].map((l) => splitRow(l.text, l.from));
      decos.push(Decoration.replace({
        widget: new TableWidget(rows, align, state.sliceDoc(first.from, last.to)),
        block: true,
      }).range(first.from, last.to));
      return false;
    },
  });
  return Decoration.set(decos);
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

export function tables({ onOpenWikiLink, getNotePath }) {
  return [
    field,
    EditorView.domEventHandlers({
      mousedown(event, view) {
        const cell = event.target.closest?.('.cm-table td, .cm-table th');
        if (!cell) return false;
        const read = view.state.facet(reading);
        const link = event.target.closest('[data-href]');
        if (link && (read || event.metaKey || event.ctrlKey)) {
          follow(link.dataset.href, { notePath: getNotePath?.() || '', onOpenWikiLink });
          return true;
        }
        if (event.target.closest('.cm-chip-wikilink')) return false; // live preview opens it
        if (read) return true;
        // Into the source of the cell that was clicked, at roughly the character clicked.
        const at = Number(cell.dataset.pos);
        // Measured as rendered text, so inside bold or code it lands a character or two early
        // — near enough, and the caret is then in the source where it can be placed exactly.
        const point = document.caretRangeFromPoint?.(event.clientX, event.clientY);
        let offset = 0;
        if (point && cell.contains(point.startContainer)) {
          const before = document.createRange();
          before.setStart(cell, 0);
          before.setEnd(point.startContainer, point.startOffset);
          offset = Math.min(before.toString().length, Number(cell.dataset.len));
        }
        event.preventDefault();
        view.dispatch({ selection: { anchor: at + offset } });
        view.focus();
        return true;
      },
    }),
  ];
}
