/*
 * The Word editor's ribbon commands, each one undo step on the document's XML (docxEditing.js
 * `run`): character and paragraph formatting (docxFormat.js), lists, tables, pictures, links and
 * page breaks (docxInsert.js), page setup, and the word count.
 */

import { layout, paragraphs, splitParagraph, replaceText } from './docxModel.js';
import { formatRuns, formatMark, wordAt, clearRuns, changeCase, align, lineSpacing, spaceAfter, indent, setList, listOf, breakBefore, setPage, runsIn } from './docxFormat.js';
import { listId, listKind, insertTable, insertPicture, wrapLink } from './docxInsert.js';

const PICTURES = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif' };

export function docxCommands(ctx) {
  const ed = ctx.editing;
  const parts = () => ctx.state.parts;
  /** The selection's paragraphs (at least the caret's). */
  const paras = ({ s, P }) => { const out = []; for (let ix = s.a.ix; ix <= s.b.ix; ix += 1) if (ctx.state.paras.has(ix)) out.push(P(ix)); return out; };
  const needText = (x) => { if (x.s.collapsed) { ctx.setStatus('Select some text first'); return false; } return true; };

  return {
    /** `change` as docxFormat.formatRuns takes it: font, size, grow, color, highlight, vertAlign, strike. */
    /**
     * With nothing selected, as in Word: the word the caret is in, or — on an empty line — the text
     * about to be typed there.
     */
    format: (change) => ed.run((x) => {
      if (x.s.collapsed) {
        const p = x.P(x.s.a.ix);
        const word = wordAt(p, x.s.a.at);
        if (word) formatRuns(p, word[0], word[1], change);
        else if (!layout(p).text) formatMark(p, change);
        else { ctx.setStatus('Select some text, or put the cursor in a word'); return false; }
        return x.s;
      }
      for (const y of x.spans) formatRuns(y.p, y.from, y.to, change);
      return x.s;
    }),
    clear: () => ed.run((x) => { if (!needText(x)) return false; for (const y of x.spans) clearRuns(y.p, y.from, y.to); return x.s; }),
    changeCase: (how) => ed.run((x) => { if (!needText(x)) return false; for (const y of x.spans) changeCase(y.p, y.from, y.to, how); return x.s; }),
    align: (how) => ed.run((x) => { for (const p of paras(x)) align(p, how); return x.s; }),
    lineSpacing: (k) => ed.run((x) => { for (const p of paras(x)) lineSpacing(p, k); return x.s; }),
    spaceAfter: (pt) => ed.run((x) => { for (const p of paras(x)) spaceAfter(p, pt); return x.s; }),
    indent: (by) => ed.run((x) => { for (const p of paras(x)) indent(p, by); return x.s; }),

    /** Bullets or numbering: off if the selection is already that kind of list, else on — continuing the list just above. */
    list: (kind) => ed.run((x) => {
      const ps = paras(x);
      const ids = ps.map(listOf);
      if (ids.every((id) => id && listKind(parts(), id) === kind)) { for (const p of ps) setList(p, null); return x.s; }
      let prev = ps[0].previousSibling;
      while (prev && prev.nodeType !== 1) prev = prev.previousSibling;
      const above = prev && listOf(prev);
      const id = above && listKind(parts(), above) === kind ? above : listId(parts(), kind);
      for (const p of ps) setList(p, id);
      return x.s;
    }),
    listAt() { const s = ed.selection(); const id = s && listOf(ctx.state.xml[s.a.ix]); return id ? listKind(parts(), id) : null; },

    pageBreak: () => ed.run((x) => {
      const at = x.cutSelection(x.s);
      if (!at) return false;
      const q = splitParagraph(at.p, at.at, ctx.state.styles.next);
      breakBefore(q);
      return { p: q, at: 0 };
    }),
    table: (rows, cols) => ed.run((x) => ({ p: insertTable(x.P(x.s.b.ix), rows, cols), at: 0 })),
    async picture(file) {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      if (!PICTURES[ext]) { ctx.setStatus('Pictures can be PNG, JPEG or GIF'); return; }
      const bytes = new Uint8Array(await file.arrayBuffer());
      let width = 400, height = 300;
      try { const bitmap = await createImageBitmap(new Blob([bytes])); ({ width, height } = bitmap); bitmap.close(); } catch { ctx.setStatus("That picture couldn't be read"); return; }
      await ed.run((x) => {
        const at = x.cutSelection(x.s);
        if (!at) return false;
        insertPicture(parts(), at.p, at.at, { bytes, ext: ext === 'jpeg' ? 'jpg' : ext, width, height, name: file.name });
        return { p: at.p, at: at.at + 1 };
      });
    },
    /** The selection made a link to `url`; with nothing selected, the address itself is inserted as the link. */
    link: (url) => ed.run((x) => {
      if (x.s.a.ix !== x.s.b.ix) { ctx.setStatus('A link stays within one paragraph'); return false; }
      const p = x.P(x.s.a.ix);
      const from = x.s.a.at;
      let to = x.s.b.at;
      if (x.s.collapsed) { replaceText(p, from, from, url); to = from + url.length; }
      formatRuns(p, from, to, { color: '0563C1', underline: 'single' });
      wrapLink(parts(), runsIn(p, from, to), url);
      return { p, at: to };
    }),
    page: (change) => ed.run(() => { setPage(ctx.state.doc, change); return ed.selection(); }, { anywhere: true }),

    /** Words in the document's body, as Word counts them (runs of letters, digits and joined punctuation). */
    words() {
      let n = 0;
      for (const p of paragraphs(ctx.state.doc)) n += (layout(p).text.match(/[\p{L}\p{N}][\p{L}\p{N}'’\-.,]*/gu) || []).length;
      return n;
    },
  };
}
