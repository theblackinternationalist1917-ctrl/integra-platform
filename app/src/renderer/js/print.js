/*
 * The page a note is printed from, for Export to PDF. It runs in a hidden window
 * (src/main/pdfExport.js), which calls `typeset` once and then `applyPrint` before each PDF.
 *
 * The note is laid out by the same renderers as reading view, so the PDF looks like the note
 * you read: callouts, tables, maths, diagrams, embeds, footnotes, highlighted code. Then a
 * copy of the finished page is frozen in place of the editor. CodeMirror draws only what is
 * on screen and redraws as things change; a frozen copy is the whole note, stays exactly as
 * it was, and can be paginated as often as the settings change without being laid out again.
 */

import { Compartment, EditorState } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';
import { ensureSyntaxTree, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { reading } from './livePreview.js';
import { renderers } from './preview.js';
import { markdownWithCode } from './code.js';
import { highlight } from './highlight.js';
import { files, fullEmbeds } from './embeds.js';
import { parseTarget } from './wikilinks.js';
import { parse as parseFrontmatter } from './frontmatter.js';
import { clean, FONT_STACKS } from './pdfSettings.js';
import { restoreLayouts } from './textLayout.js';

const EXTERNAL = /^(https?|mailto):/i;
/** Laid out and quiet for this long counts as finished. */
const QUIET_MS = 350;
const SETTLE_CAP_MS = 15000;
/** The renderers, added once the whole note is in view (see `typeset`). */
const rendering = new Compartment();

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};

/** A heading's text as an anchor: `## Rates & *Km*` → `rates-km`. */
export function slug(text) {
  return text.toLowerCase().replace(/[*_`~=[\]]/g, '').trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'section';
}

/** The text of the heading a node spans: ATX markers and closing hashes gone, Setext underline gone. */
const headingText = (state, node) => state.sliceDoc(node.from, node.to).split('\n')[0].replace(/^\s*#+\s*|\s+#+\s*$/g, '');

/*
 * What paper needs from the markdown that the screen does not.
 *
 * Headings become headings to Chromium, whose PDF bookmarks are built from them, and carry ids
 * for links to land on. Web links become real links, so they can be clicked in the PDF; on
 * screen they are spans that open on a click, which a PDF knows nothing of.
 */
function printMarks(state) {
  const decos = [];
  const seen = new Map();
  syntaxTree(state).iterate({
    enter(node) {
      const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(node.name);
      if (heading) {
        let id = slug(headingText(state, node));
        const n = seen.get(id) || 0;
        seen.set(id, n + 1);
        if (n) id = `${id}-${n}`;
        const level = heading[1];
        decos.push(Decoration.line({
          class: `print-h print-h${level}`,
          attributes: { id, role: 'heading', 'aria-level': level },
        }).range(state.doc.lineAt(node.from).from));
        return false;
      }
      let href = null;
      if (node.name === 'Link') {
        const url = node.node.getChild('URL');
        href = url && state.sliceDoc(url.from, url.to);
      } else if (node.name === 'URL' || node.name === 'Autolink') {
        href = state.sliceDoc(node.from, node.to).replace(/^<|>$/g, '');
      }
      if (href && /^www\./i.test(href)) href = `https://${href}`;
      if (href && EXTERNAL.test(href) && node.to > node.from) {
        decos.push(Decoration.mark({ tagName: 'a', attributes: { href } }).range(node.from, node.to));
        return false;
      }
      return undefined;
    },
  });
  return Decoration.set(decos, true);
}
const marks = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = printMarks(view.state); }
  update(update) {
    if (update.docChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) this.decorations = printMarks(update.state);
  }
}, { decorations: (plugin) => plugin.decorations });

/** The note's name as its title, unless the note already opens with it as a `# ` heading. */
function titleFor(name, text) {
  const body = text.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const first = body.split('\n').find((line) => line.trim());
  const opening = /^#\s+(.*?)\s*#*\s*$/.exec(first || '');
  if (opening && opening[1].toLowerCase() === name.toLowerCase()) return null;
  return el('h1', 'print-title', name);
}

/** Properties as a plain two-column table: on paper there is nothing to edit. */
function propertiesFor(text) {
  const entries = parseFrontmatter(text)?.entries ?? [];
  if (!entries.length) return null;
  const table = el('table', 'print-props');
  for (const { key, value } of entries) {
    const row = el('tr');
    // A list written inline, `[a, b]`, reads as a list too.
    const flow = typeof value === 'string' && /^\[.*\]$/.test(value.trim()) ? value.trim().slice(1, -1).split(',').map((v) => v.trim()) : null;
    const shown = Array.isArray(value) ? value : flow;
    row.append(el('th', null, key), el('td', null, shown ? shown.join(', ') : String(value)));
    table.append(row);
  }
  return table;
}

/** Nothing loading, and nothing changed for a moment — or the cap, whichever is first. */
async function settled(view) {
  const root = view.dom;
  let changed = Date.now();
  const watch = new MutationObserver(() => { changed = Date.now(); });
  watch.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
  const busy = () => [...root.querySelectorAll('img')].some((img) => !img.complete)
    || [...root.querySelectorAll('.cm-embed')].some((box) => box.textContent === '…' && !box.children.length)
    || Boolean(root.querySelector('.cm-diagram:not(.is-error):not(:has(svg))'));
  const start = Date.now();
  while (Date.now() - start < SETTLE_CAP_MS && (busy() || Date.now() - changed < QUIET_MS)) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    view.measure(); // a hidden window may never get a frame, and measuring is what draws
  }
  watch.disconnect();
  await document.fonts.ready;
}

/** The frozen copy, with what only works live replaced by what paper can show. */
function freeze(view, name) {
  const copy = view.dom.cloneNode(true);
  copy.querySelector('.cm-content')?.removeAttribute('contenteditable');
  // CodeMirror's scaffolding: cursor anchors beside widgets, and the empty spans hidden
  // markup leaves. Invisible on screen; on paper, noise in the PDF's structure.
  for (const node of copy.querySelectorAll('img.cm-widgetBuffer, span[contenteditable="false"]:not([class]):empty')) node.remove();
  // The space after a hidden `#`, which would indent the heading and its bookmark.
  for (const heading of copy.querySelectorAll('.print-h')) {
    const first = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT).nextNode();
    if (first) first.textContent = first.textContent.replace(/^\s+/, '');
  }
  // A PDF inside a frame, a recording, a film: a label naming the file, since none of them print.
  for (const media of copy.querySelectorAll('iframe, audio, video')) {
    const src = decodeURIComponent((media.getAttribute('src') || '').split('#')[0].split('/').pop() || '');
    media.replaceWith(el('div', 'print-file', media.title || src || 'Attachment'));
  }
  // `[[#Heading]]` and `[[This note#Heading]]` go to the heading, within the PDF.
  for (const chip of copy.querySelectorAll('.cm-chip-wikilink[data-target]')) {
    const link = parseTarget(chip.dataset.target);
    if (!link.heading || (link.name && link.name.toLowerCase() !== name.toLowerCase())) continue;
    const id = slug(link.heading);
    if (!copy.querySelector(`#${CSS.escape(id)}`)) continue;
    const anchor = el('a');
    anchor.href = `#${id}`;
    chip.replaceWith(anchor);
    anchor.append(chip);
  }
  return copy;
}

/** The fonts chosen in Settings → Appearance, as the app's pre-paint script applies them. */
function applyFonts() {
  try {
    const fonts = JSON.parse(localStorage.getItem('integra:fonts') || '{}');
    for (const [prop, stack] of Object.entries(fonts)) document.documentElement.style.setProperty(prop, stack);
  } catch { /* the defaults are fine */ }
}

window.typeset = async ({ path, name }) => {
  restoreLayouts();
  applyFonts();
  const vault = window.integra.vault;
  const [{ content: text }, all] = await Promise.all([vault.read(path), files(vault)]);
  const page = document.getElementById('page');
  const state = EditorState.create({
    doc: text,
    extensions: [
      EditorView.lineWrapping,
      markdownWithCode(),
      syntaxHighlighting(highlight),
      reading.of(true),
      EditorView.editable.of(false),
      EditorState.readOnly.of(true),
      fullEmbeds.of(true),
      rendering.of([]),
    ],
  });
  // Parsed to the end before anything is drawn. CodeMirror parses as far as the screen and
  // then in idle time, so the renderers would otherwise leave the back half as raw markdown.
  ensureSyntaxTree(state, state.doc.length, 10000);
  const view = new EditorView({ parent: page, state });
  view.dom.classList.add('editor', 'is-reading');
  // The whole note, not the screenful CodeMirror would otherwise draw. This is the flag its
  // own print handler sets for the moment of a print; here the page exists only to be printed.
  view.viewState.printing = true;
  view.measure();
  // Only then the renderers, so each is built with the whole note in view. Added from the
  // start they are built for the first screenful, and several never look past it again.
  view.dispatch({
    effects: rendering.reconfigure([
      renderers({ onOpenWikiLink() {}, onOpenTag() {}, getNotePath: () => path, getNotes: () => all, vault }),
      marks,
    ]),
  });
  view.measure();
  await settled(view);
  if (view.viewport.to < view.state.doc.length) throw new Error('the note was not laid out in full');
  const copy = freeze(view, name);
  view.dom.replaceWith(copy);
  view.destroy();
  page.prepend(...[titleFor(name, text), propertiesFor(text)].filter(Boolean));
  return true;
};

/** The settings the page carries itself; the rest are the PDF's, and Chromium's to apply. */
window.applyPrint = async (raw) => {
  const { title, properties, breakH1, font, fontSize, lineHeight } = clean(raw);
  document.body.classList.toggle('with-title', Boolean(title));
  document.body.classList.toggle('with-properties', Boolean(properties));
  document.body.classList.toggle('break-h1', Boolean(breakH1));
  const style = document.getElementById('page').style;
  for (const [key, value] of [
    ['--font-prose', FONT_STACKS[font]],
    ['--size-editor', fontSize ? `${fontSize}pt` : null],
    ['--text-scale', fontSize ? '1' : null],
    ['--leading-prose', lineHeight || null],
  ]) {
    if (value) style.setProperty(key, value);
    else style.removeProperty(key);
  }
  await document.fonts.ready;
  return true;
};
