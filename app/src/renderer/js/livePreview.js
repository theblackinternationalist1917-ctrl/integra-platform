/*
 * Live preview: the markdown renders in place, and reveals its source where you are working.
 *
 * The rule is one sentence — **a construct shows its markers only while the cursor is inside
 * it** — and everything below is that rule applied to different node types. Hiding markers
 * unconditionally would be a reader, not an editor; showing them always is what a plain
 * textarea already does.
 *
 * Two mechanisms, because markdown needs both:
 *
 *   the syntax tree   for anything Lezer already parses — headings, emphasis, code, quotes
 *   regex over lines  for wikilinks, tags and highlights, which base markdown has no nodes
 *                     for and which are ours rather than CommonMark's
 *
 * The regex pass only runs over the visible ranges, so a very long note costs the same as a
 * short one.
 */

import { titleHeading } from './inlineTitle.js';
import { Facet } from '@codemirror/state';
import { Decoration, ViewPlugin, EditorView } from '@codemirror/view';
import { ImageWidget, TaskWidget, ChipWidget, BulletWidget } from './previewWidgets.js';
import { syntaxTree } from '@codemirror/language';
import { footnoteRanges, scan, firstRef } from './footnotes.js';

/*
 * Reading view: this same rendering with the reveal rule switched off. Nothing is being
 * edited, so nothing is source — every marker stays hidden wherever the caret happens to be.
 */
export const reading = Facet.define({ combine: (values) => values.some(Boolean) });

/** Marker nodes whose text is punctuation rather than content. */
const MARKS = new Set([
  'HeaderMark',
  'EmphasisMark',
  'StrongEmphasisMark',
  'StrikethroughMark',
  'CodeMark',
  'QuoteMark',
  'LinkMark',
]);

/*
 * `URL` is punctuation in `[text](url)` — the text is what you read — and it is the entire
 * content of a bare autolink, where hiding it makes the link vanish from the document. So
 * it is hidden only when a `Link` encloses it.
 */
const CONDITIONAL_MARKS = new Set(['URL']);

/*
 * Constructs that reveal as a whole rather than mark by mark.
 *
 * An inline construct is a thing you are inside: put the caret in the middle of some bold
 * text and you are editing that bold text, so its `**` belong on screen. A block construct
 * is a thing you are *in* — a heading, a quote, a list — and its marker is not something you
 * are editing merely because the caret is somewhere on the line. That distinction is the
 * whole difference between a `#` that flickers on as you type a title and one that stays out
 * of the way.
 */
const INLINE_PARENTS = new Set([
  'Emphasis', 'StrongEmphasis', 'Strikethrough', 'InlineCode', 'Link', 'Image',
]);

/*
 * Regions whose text is literal. Markdown inside them is not markup, so the regex pass
 * must not decorate there — a `#tag` in a shell script is a comment, and `[[x]]` in a code
 * sample is what the sample says.
 *
 * Taken from the syntax tree rather than matched by hand: a line-level `\`\`\`` test only
 * catches the fence itself, not the lines between two fences, and catches nothing at all
 * for indented or inline code.
 */
const LITERAL = new Set(['FencedCode', 'CodeBlock', 'CodeText', 'InlineCode', 'Comment']);

const HIDE = Decoration.replace({});
/** Block code, line by line, so it can be set in mono. Inline code is a span, not a line. */
const CODE_LINE = Decoration.line({ class: 'code-block' });
const CODE_FIRST = Decoration.line({ class: 'code-block code-block-first' });
const CODE_LAST = Decoration.line({ class: 'code-block code-block-last' });
/** A thematic break drawn as a rule; the line keeps its height so nothing jumps. */
const RULE_LINE = Decoration.line({ class: 'cm-hr' });

/** `[[Some note]]` and `[[Some note|shown]]`. Not CommonMark; ours. */
const WIKILINK = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
/** `#tag`, `#nested/tag`. Must not match a heading's `#`, hence the leading boundary. */
const TAG = /(^|[^\w&#/])#([A-Za-z][\w/-]*)/g;
/** `==highlight==` */
const HIGHLIGHT = /==([^=]+)==/g;
/** `- [ ] thing` / `- [x] thing`, at the head of a list item. */
const TASK = /^(\s*[-*+]\s+)\[([ xX])\]/;
/** `![alt](path)`. The path stops at whitespace, so a title after it is left out of it. */
const IMAGE = /!\[([^\]]*)\]\(([^)\s]+)\)/g;

/** `Note#Part` as `Note › Part`, `#Part` as `Part`: where a heading link goes, readably. */
function linkLabel(target) {
  return target.split('#').map((s) => s.trim()).filter(Boolean).join(' › ');
}

/** A block id, `^quote-1`, at the end of a line: the target of a `[[Note#^quote-1]]` link. */
const BLOCK_ID = /\s(\^[\w-]+)\s*$/;
const DIM = Decoration.mark({ class: 'cm-block-id' });

/** Does the selection touch this range? If so its source stays visible. */
function touches(state, from, to) {
  if (state.facet(reading)) return false;
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true;
  }
  return false;
}

export function build(view, notePath = '') {
  const { state } = view;
  const found = [];
  const title = titleHeading(state.doc, notePath);
  if (title >= 0) found.push({ from: title, to: title, deco: Decoration.line({ class: 'cm-note-title' }) });

  /*
   * Images are located first, because they have to *suppress* the tree pass rather than
   * compete with it.
   *
   * An `![alt](path)` contains LinkMark and URL nodes, which the tree pass hides
   * individually. Those hides begin at the same offset as the whole-image range, and the
   * de-overlap step keeps the shorter span — so the image decoration was being discarded
   * every time and the note showed a bare path where a picture should be. Marking the range
   * up front and skipping any mark inside it removes the competition instead of trying to
   * win it.
   */
  const images = [];
  for (const { from, to } of view.visibleRanges) {
    const firstLine = state.doc.lineAt(from).number;
    const lastLine = state.doc.lineAt(to).number;
    for (let n = firstLine; n <= lastLine; n += 1) {
      const line = state.doc.line(n);
      for (const m of line.text.matchAll(IMAGE)) {
        const start = line.from + m.index;
        const end = start + m[0].length;
        // Strictly inside, so a caret resting at either boundary still leaves the image
        // standing — which is what makes a paste look like inserting a picture.
        if (!state.facet(reading) && state.selection.ranges.some((r) => r.from < end && r.to > start)) {
          continue;
        }
        images.push({ from: start, to: end, alt: m[1], link: m[2] });
      }
    }
  }
  // Footnotes compete with the tree the same way: `[^1]: text` parses as a link reference.
  const notes = footnoteRanges(state, view.visibleRanges)
    .filter((r) => !touches(state, r.from, r.to));
  const inImage = (from, to) => [...images, ...notes].some((r) => from < r.to && to > r.from);

  // --- tree pass: hide punctuation, and note where the text is literal ------------------
  const literal = [];
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter(node) {
        if (LITERAL.has(node.name)) {
          literal.push({ from: node.from, to: node.to });
          // Block code gets a line class so it is set in mono; inline code is a span and
          // is handled by the `monospace` highlight tag instead.
          if (node.name === 'FencedCode' || node.name === 'CodeBlock') {
            const first = state.doc.lineAt(node.from).number;
            const last = state.doc.lineAt(node.to).number;
            for (let n = first; n <= last; n += 1) {
              const line = state.doc.line(n);
              const edge = n === first ? CODE_FIRST : n === last ? CODE_LAST : CODE_LINE;
              found.push({ from: line.from, to: line.from, deco: edge });
            }
          }
          return;
        }
        // A bullet is drawn as a dot, except where the caret is on it or it opens a task,
        // whose checkbox already stands in for it.
        if (node.name === 'ListMark' && node.node.parent?.parent?.name === 'BulletList') {
          const line = state.doc.lineAt(node.from);
          if (!touches(state, node.from, node.to) && !TASK.test(line.text)) {
            found.push({ from: node.from, to: node.to, deco: Decoration.replace({ widget: new BulletWidget() }) });
          }
          return;
        }
        // `---` becomes a rule across the page, and turns back into dashes under the caret.
        if (node.name === 'HorizontalRule') {
          if (touches(state, node.from, node.to)) return;
          found.push({ from: state.doc.lineAt(node.from).from, to: state.doc.lineAt(node.from).from, deco: RULE_LINE });
          found.push({ from: node.from, to: node.to, deco: HIDE });
          return;
        }
        const isMark =
          MARKS.has(node.name) ||
          // Hidden only inside a link; a bare autolink's URL is its own content.
          (CONDITIONAL_MARKS.has(node.name) && node.node.parent?.name === 'Link');
        if (!isMark) return;
        // Revealed when the selection touches the marker, or the inline construct the
        // marker belongs to — never merely because the caret is somewhere on the line.
        if (touches(state, node.from, node.to)) return;
        const parent = node.node.parent;
        if (parent && INLINE_PARENTS.has(parent.name) && touches(state, parent.from, parent.to)) {
          return;
        }
        // Inside an image the whole range is replaced by the picture; hiding its brackets
        // separately would win the de-overlap and leave the path showing as text.
        if (inImage(node.from, node.to)) return;
        // A zero-width range would be a no-op decoration and CodeMirror rejects it.
        if (node.to > node.from) found.push({ from: node.from, to: node.to, deco: HIDE });
      },
    });
  }
  const inLiteral = (from, to) => literal.some((r) => from < r.to && to > r.from);

  // --- regex pass: the constructs base markdown has no nodes for -------------------------
  for (const { from, to } of view.visibleRanges) {
    const firstLine = state.doc.lineAt(from).number;
    const lastLine = state.doc.lineAt(to).number;
    for (let n = firstLine; n <= lastLine; n += 1) {
      const line = state.doc.line(n);

      // Checkboxes render on every line, active or not — see TaskWidget.
      const task = TASK.exec(line.text);
      if (task) {
        // The bullet goes with the box. A drawn checkbox sitting after a visible `-` reads
        // as two markers for one thing, so the replacement swallows the list mark too —
        // except on the line being edited, where the source has to stay reachable.
        // Indentation is kept either way, or a nested task would jump to the margin.
        const indent = /^\s*/.exec(line.text)[0].length;
        const onLine = !state.facet(reading)
          && state.doc.lineAt(state.selection.main.head).number === n;
        const start = line.from + (onLine ? task[1].length : indent);
        found.push({
          from: start,
          to: line.from + task[1].length + 3, // through the closing `]`
          deco: Decoration.replace({ widget: new TaskWidget(task[2].toLowerCase() === 'x') }),
        });
      }

      // NB: iterate the match objects. Destructuring to `[match, a, b]` binds `match` to
      // the matched *string*, whose `.index` is undefined and whose `[0]` is its first
      // character — which silently produced NaN ranges for every wikilink.
      for (const m of line.text.matchAll(WIKILINK)) {
        const from = line.from + m.index;
        const to = from + m[0].length;
        if (inLiteral(from, to) || touches(state, from, to)) continue;
        const [, target, label] = m;
        found.push({
          from,
          to,
          deco: Decoration.replace({
            widget: new ChipWidget(label || linkLabel(target), 'wikilink', target),
          }),
        });
      }
      for (const m of line.text.matchAll(TAG)) {
        // Group 1 is the character before the `#`, which is not part of the tag.
        const from = line.from + m.index + m[1].length;
        const to = from + m[0].length - m[1].length;
        if (inLiteral(from, to) || touches(state, from, to)) continue;
        found.push({
          from,
          to,
          deco: Decoration.replace({ widget: new ChipWidget(`#${m[2]}`, 'tag') }),
        });
      }
      const blockId = BLOCK_ID.exec(line.text);
      if (blockId) {
        const from = line.from + blockId.index;
        const to = line.from + blockId.index + blockId[0].length;
        // Hidden when reading; dimmed while editing, where it is still something you might edit.
        if (!inLiteral(from, to) && !touches(state, from, to)) {
          found.push({ from, to, deco: state.facet(reading) ? HIDE : DIM });
        }
      }
      for (const m of line.text.matchAll(HIGHLIGHT)) {
        const from = line.from + m.index;
        const to = from + m[0].length;
        if (inLiteral(from, to) || touches(state, from, to)) continue;
        found.push({
          from,
          to,
          deco: Decoration.replace({ widget: new ChipWidget(m[1], 'highlight') }),
        });
      }
    }
  }

  // Line decorations and replace decorations sort by different sides at the same offset,
  // which a RangeSetBuilder will not accept — it throws, and the throw takes the editor
  // down. `Decoration.set(..., true)` sorts them properly, so ordering is its problem.
  //
  // Overlap is still ours: two *replace* decorations over the same text throw whatever the
  // order, and a tag inside a link overlaps by construction. Line decorations are
  // zero-width and cannot overlap anything, so they pass through untouched.
  // Images, now that the literal ranges are known: one inside a code fence is a sample of
  // markdown, not an image.
  for (const image of images) {
    if (inLiteral(image.from, image.to)) continue;
    found.push({
      from: image.from,
      to: image.to,
      deco: Decoration.replace({ widget: new ImageWidget(image.alt, image.link, notePath) }),
    });
  }

  for (const note of notes) {
    if (inLiteral(note.from, note.to)) continue;
    found.push({ from: note.from, to: note.to, deco: Decoration.replace({ widget: note.widget }) });
  }

  const lines = found.filter((d) => d.from === d.to);
  const spans = found.filter((d) => d.from !== d.to).sort((a, b) => a.from - b.from || a.to - b.to);

  const kept = [];
  let cursor = -1;
  for (const span of spans) {
    if (span.from < cursor) continue; // overlaps something already placed; the outer wins
    kept.push(span);
    cursor = span.to;
  }

  return Decoration.set(
    [...lines, ...kept].map(({ from, to, deco }) => deco.range(from, to)),
    true,
  );
}

export function livePreview({ onOpenWikiLink, onOpenTag, getNotePath } = {}) {
  return ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.decorations = build(view, getNotePath?.() || '');
      }
      update(update) {
        // Selection too, not just the document: moving the caret into a heading is what
        // reveals its `#`, and that is a selection change with no edit.
        const switched = update.startState.facet(reading) !== update.state.facet(reading);
        if (update.docChanged || update.selectionSet || update.viewportChanged || switched) {
          this.decorations = build(update.view, getNotePath?.() || '');
        }
      }
    },
    {
      decorations: (plugin) => plugin.decorations,
      eventHandlers: {
        mousedown(event, view) {
          // A remote image was never loaded; clicking it hands the URL to the real browser
          // rather than fetching it here, so opening a note still cannot report that you
          // opened it.
          const remote = event.target.closest?.('.cm-remote-image');
          if (remote) {
            window.open(remote.dataset.href, '_blank');
            return true;
          }
          const box = event.target.closest?.('.cm-task');
          if (box) {
            // Position from the DOM rather than from the click coordinates: `posAtDOM`
            // gives the document offset of this exact widget, which stays correct when
            // several tasks share a line's worth of wrapped text.
            const at = view.posAtDOM(box);
            const line = view.state.doc.lineAt(at);
            const task = /^(\s*[-*+]\s+)\[([ xX])\]/.exec(line.text);
            if (!task) return false;
            const markAt = line.from + task[1].length + 1;
            view.dispatch({
              changes: { from: markAt, to: markAt + 1, insert: task[2] === ' ' ? 'x' : ' ' },
            });
            return true;
          }
          const chip = event.target.closest?.('.cm-chip');
          if (!chip) return false;
          if (chip.classList.contains('cm-chip-wikilink')) {
            onOpenWikiLink?.(chip.dataset.target, event);
            return true;
          }
          if (chip.classList.contains('cm-chip-tag')) {
            onOpenTag?.(chip.dataset.target);
            return true;
          }
          // A number goes to its definition, a definition's number back to the reference.
          if (chip.classList.contains('cm-chip-footnote') || chip.classList.contains('cm-chip-footnote-def')) {
            const text = view.state.doc.toString();
            const at = chip.classList.contains('cm-chip-footnote')
              ? scan(text).defs.get(chip.dataset.target)?.at ?? -1
              : firstRef(text, chip.dataset.target);
            if (at < 0) return true;
            view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'center' }) });
            return true;
          }
          return false;
        },
      },
    },
  );
}
