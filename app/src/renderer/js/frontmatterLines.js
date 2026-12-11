/*
 * Frontmatter, marked line by line (split from editor.js).
 */
import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, ViewPlugin } from '@codemirror/view';

/*
 * Frontmatter, marked line by line.
 *
 * A YAML block is data and the body is prose, and typesetting them identically is what made
 * a note open on a wall of evenly-spaced metadata. The lines get a class; `editor.css`
 * gives them a mono face, a smaller size and tighter leading.
 *
 * Only a block that opens on line 1 counts — a `---` further down is a horizontal rule, and
 * treating it as frontmatter would restyle half the document.
 */
const FRONTMATTER = Decoration.line({ class: 'frontmatter' });
const FRONTMATTER_EDGE = Decoration.line({ class: 'frontmatter frontmatter-edge' });

function frontmatterRanges(state) {
  const builder = new RangeSetBuilder();
  if (state.doc.lines < 2 || state.doc.line(1).text.trim() !== '---') return builder.finish();

  let close = 0;
  for (let n = 2; n <= state.doc.lines; n += 1) {
    if (state.doc.line(n).text.trim() === '---') { close = n; break; }
  }
  // An unterminated block is someone mid-edit, not a document whose whole body is metadata.
  if (!close) return builder.finish();

  for (let n = 1; n <= close; n += 1) {
    const line = state.doc.line(n);
    builder.add(line.from, line.from, n === 1 || n === close ? FRONTMATTER_EDGE : FRONTMATTER);
  }
  return builder.finish();
}

export const frontmatterLines = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.decorations = frontmatterRanges(view.state);
    }
    update(update) {
      if (update.docChanged) this.decorations = frontmatterRanges(update.state);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
