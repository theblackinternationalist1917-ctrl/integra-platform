/*
 * The editing surface: CodeMirror 6 over the vault.
 *
 * **Appearance lives in CSS, not in a theme object.** CodeMirror's usual pattern is
 * `EditorView.theme({...})` with colours baked into JavaScript. That would put a second
 * source of truth beside `tokens.css` and make the palettes, the density setting and the
 * theme crossfade stop working inside the editor. So the highlight style assigns *class
 * names* and `editor.css` paints them — one token system, everywhere.
 *
 * **Programmatic writes are annotated.** Loading a file, or an accepted assistant edit, must not look
 * like typing, or every disk read would schedule a save of what was just read.
 */

import { EditorState, Annotation, Compartment } from '@codemirror/state';
import {
  EditorView, keymap, drawSelection,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { insertNewlineContinueMarkup, deleteMarkupBackward } from '@codemirror/lang-markdown';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { syntaxHighlighting, bracketMatching } from '@codemirror/language';
import { highlight } from './highlight.js';
import { readingExtensions } from './editorReading.js';
import { renderers } from './preview.js';
import { markdownKeymap } from './markdownCommands.js';
import { completion, completionKeymap } from './complete.js';
import { statsFor } from './stats.js';
import { attachments } from './attach.js';
import { editorKit, options, optionExtension, DEFAULT_OPTIONS } from './editorKit.js';
import { markdownWithCode } from './code.js';
import { openSearchPanel } from '@codemirror/search';
import { frontmatterLines } from './frontmatterLines.js';
import { remeasure } from './remeasure.js';
import { sharedExtensions, sharedKeymap, commentMarks } from './collabEditor.js';
import { permissionExtensions, permissionNotice } from './editorPermissions.js';

const AUTOSAVE_MS = 800;

/** Marks a change the app made, so the save listener can ignore its own writes. */
const External = Annotation.define();

/*
 * Reading view, as a compartment: switching reconfigures the open note rather than reloading
 * it, so the scroll position and the undo history both survive a look at the rendered page.
 */
const readingMode = new Compartment();
const permissionMode = new Compartment();
/** Live preview, or source mode's plain markdown. Reading view always renders. */
const preview = new Compartment();

export class Editor {
  constructor(host, { vault, collab, onState, onStats, onStatus, onOpenWikiLink, onOpenTag, getNotes, title = true }) {
    this.host = host; this.inlineTitle = title;
    this.vault = vault;
    /** Shared vaults (collab.js): a note open live, or null for a note saved to its file. */
    this.collab = collab;
    this.session = null;
    this.getNotes = getNotes ?? (() => []);
    this.onState = onState;
    this.onStats = onStats;
    this.onStatus = onStatus;
    this.onOpenWikiLink = onOpenWikiLink;
    this.onOpenTag = onOpenTag;
    this.path = null;
    this.timer = null;
    this.conflict = null;
    /** Edits made, and edits on disk: a flush with nothing new writes nothing. */
    this.revision = 0;
    this.savedRevision = 0;
    /** Reading or editing. Belongs to the pane, not the note, so it holds across notes. */
    this.reading = false;
    this.writable = true;
    /** Settings → Appearance → Editor: line numbers, Vim, spellcheck, source mode. */
    this.options = { ...DEFAULT_OPTIONS };

    this.view = new EditorView({
      parent: host,
      state: this.#stateFor(''),
    });
    this.view.dom.classList.add('editor');
    this.permissionNotice = permissionNotice(this.view.dom);
    // Find works while reading too. The page is focused then rather than the text, so the
    // editor's own ⌘F binding never sees the key; this catches it on the way.
    this.view.scrollDOM.addEventListener('keydown', (event) => {
      if (this.reading && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        openSearchPanel(this.view);
      }
    });
    this.setVisible(false);
  }

  get isOpen() {
    return this.path !== null;
  }

  get value() {
    return this.view.state.doc.toString();
  }

  /** Whether the open note is live in a shared vault (its file is written by the sync). */
  get shared() {
    return this.session !== null;
  }

  #stateFor(doc, session = null) {
    return EditorState.create({
      doc,
      extensions: [
        // First, when on: Vim's keymap has to see a key before every other keymap does.
        options.vim.of(optionExtension.vim(this.options.vim)),
        options.lineNumbers.of(optionExtension.lineNumbers(this.options.lineNumbers)),
        options.spellcheck.of(optionExtension.spellcheck(this.options.spellcheck)),
        editorKit(),
        // A live note's undo is the shared document's, and takes back only your own typing.
        session ? sharedExtensions(session) : history(),
        drawSelection(),
        // No active-line wash: the caret marks where you are, and a band across the page looks cheap (user).
        bracketMatching(),
        closeBrackets(),
        EditorView.lineWrapping,
        markdownWithCode(),
        syntaxHighlighting(highlight),
        frontmatterLines,
        remeasure(),
        readingMode.of(readingExtensions(this.reading, External)),
        permissionMode.of(permissionExtensions(this.writable, External)),
        preview.of(this.#previewFor()),
        completion(() => this.getNotes(), this.vault),
        attachments({
          vault: this.vault,
          getNotePath: () => this.path,
          onStatus: (text) => this.onStatus?.(text),
        }),
        // Order is the whole point: ours first, so `Mod-b` reaches toggleBold rather than
        // the default's cursor-left-by-character, and `Enter` continues a list rather than
        // inserting a bare newline.
        keymap.of([
          // First: its handlers return false unless the completion menu is open, and bound
          // any later `Enter` would reach list continuation and the menu could never be
          // accepted.
          ...completionKeymap,
          ...markdownKeymap,
          { key: 'Enter', run: insertNewlineContinueMarkup },
          { key: 'Backspace', run: deleteMarkupBackward },
          ...closeBracketsKeymap,
          ...(session ? [] : historyKeymap),
          ...defaultKeymap,
          indentWithTab,
        ]),
        session ? [sharedKeymap, ...(this.comments ? commentMarks(this.comments) : [])] : [],
        EditorView.updateListener.of((update) => {
          // Selection counts as a change here: the status bar reports the selection when
          // there is one, so moving the cursor has to refresh it even though nothing was
          // typed.
          if (update.docChanged || update.selectionSet) this.#stats();
          if (!update.docChanged || this.session) return; // a live note is saved by the sync
          if (update.transactions.some((tr) => tr.annotation(External))) return;
          this.#scheduleSave();
        }),
      ],
    });
  }

  setVisible(visible) {
    this.view.dom.hidden = !visible;
    this.permissionNotice(this.view.dom.dataset.permission || '', visible);
    this.view.dom.dispatchEvent(new Event('integra:note-view-changed'));
  }

  setWritable(on, reason = '') {
    this.writable = Boolean(on);
    this.view.dispatch({ effects: permissionMode.reconfigure(permissionExtensions(this.writable, External)) });
    this.view.dom.dataset.permission = reason;
    this.permissionNotice(reason, !this.view.dom.hidden);
    if (!on) clearTimeout(this.timer);
    window.dispatchEvent(new Event('integra:permissions-changed'));
  }

  get canRename() { return this.writable && !this.collab?.permission(this.path).readOnly; }

  /** The rendering extensions, or none in source mode — unless the note is being read. */
  #previewFor() {
    if (this.options.source && !this.reading) return [];
    return renderers({
      title: this.inlineTitle, onOpenWikiLink: (target, event, context) => this.onOpenWikiLink?.(target, event, context),
      onOpenTag: (target) => this.onOpenTag?.(target),
      // The note's own path, because a markdown link is relative to the file it is in.
      getNotePath: () => this.path || '',
      getNotes: () => this.getNotes(),
      vault: this.vault,
    });
  }

  /** Apply editor options from Settings to the open note, and to every note after it. */
  setOptions(next) {
    this.options = { ...this.options, ...next };
    this.view.dom.classList.toggle('is-wide', this.options.readable === false);
    this.view.dispatch({
      effects: [
        ...Object.keys(options).map((name) => options[name].reconfigure(optionExtension[name](this.options[name]))),
        preview.reconfigure(this.#previewFor()),
      ],
    });
  }

  /** Switch the pane between editing and reading. */
  setReading(on) {
    this.reading = on;
    this.view.dispatch({
      effects: [readingMode.reconfigure(readingExtensions(on, External)), preview.reconfigure(this.#previewFor())],
    });
    this.view.dom.classList.toggle('is-reading', on);
    // A page that cannot be edited cannot take focus either, so the arrow keys reached
    // nothing. Focusing the scroller instead gives them the browser's own scrolling — and a
    // click anywhere on the text lands focus there too, as the nearest focusable ancestor.
    if (on) {
      this.view.scrollDOM.tabIndex = 0;
      if (this.isOpen) this.view.scrollDOM.focus({ preventScroll: true });
    } else {
      this.view.scrollDOM.removeAttribute('tabindex');
      if (this.isOpen) this.view.focus();
    }
    this.view.dom.dispatchEvent(new Event('integra:note-view-changed'));
  }

  async open(path) {
    const sequence = this.openSequence = (this.openSequence || 0) + 1;
    await this.flush(); // never carry a pending write across a file change
    if (sequence !== this.openSequence) return null;
    // In a shared vault the note opens live; otherwise (or if it is not in the vault yet) from its file.
    const session = await this.collab?.attach(path);
    if (sequence !== this.openSequence) return null;
    const note = session ? { path, content: session.ytext.toString() } : await this.vault.read(path);
    if (sequence !== this.openSequence) return null;
    this.session = session || null;
    const another = path !== this.path;
    this.path = path;
    const permission = this.collab?.permission(path);
    this.writable = permission?.writable !== false;
    this.conflict = null;
    this.savedRevision = this.revision;
    // A fresh state rather than a dispatch: undo history belongs to the file, so opening
    // another note must not leave the previous one's edits on the undo stack.
    this.view.setState(this.#stateFor(note.content, this.session));
    // The page scrolls in the host, which setState leaves alone: another note starts at its top.
    if (another) this.host.scrollTop = 0;
    this.view.dom.dataset.permission = permission?.reason || (permission?.readOnly ? 'Read-only for members — administrators may edit the contents' : '');
    this.setVisible(true);
    // Straight to the page when reading, so the arrow keys scroll the note just opened.
    if (this.reading) this.view.scrollDOM.focus({ preventScroll: true });
    this.#state(this.session ? 'saved-local' : '');
    this.#stats(true);
    return note;
  }

  close() {
    this.openSequence = (this.openSequence || 0) + 1;
    this.path = null;
    this.session = null;
    this.collab?.detach();
    this.savedRevision = this.revision;
    clearTimeout(this.statsTimer);
    this.onStats?.(null);
    this.view.setState(this.#stateFor(''));
    this.setVisible(false);
  }

  reportSave(state, detail) { this.#state(state, detail); }

  focus() {
    this.view.focus();
  }

  /**
   * Put the cursor on a line and bring it into view.
   *
   * Centred rather than merely scrolled into view: arriving at a line pinned to the bottom
   * edge with no following context is disorienting when you got there from a mention that
   * was showing you exactly that context.
   */
  gotoLine(number) {
    const clamped = Math.max(1, Math.min(this.view.state.doc.lines, number || 1));
    const line = this.view.state.doc.line(clamped);
    this.view.dispatch({
      selection: { anchor: line.from },
      effects: EditorView.scrollIntoView(line.from, { y: 'center' }),
    });
    this.view.focus();
  }

  /** Replace the text without it counting as an edit — a disk reload, or an accepted assistant edit. */
  setContent(text) {
    this.view.dispatch({
      changes: { from: 0, to: this.view.state.doc.length, insert: text },
      annotations: External.of(true),
    });
  }

  /**
   * The heading block the cursor sits in.
   *
   * The assistant is told which section is active, not handed the whole note: a note is
   * exactly the long-and-mostly-irrelevant input a model degrades on. This is the unit a
   * person means by "this bit".
   */
  sectionAtCursor() {
    const { state } = this.view;
    const cursorLine = state.doc.lineAt(state.selection.main.head).number;
    const isHeading = (n) => /^#{1,6}\s/.test(state.doc.line(n).text);

    let start = cursorLine;
    while (start > 1 && !isHeading(start)) start -= 1;
    let end = cursorLine + 1;
    while (end <= state.doc.lines && !isHeading(end)) end += 1;

    const text = state.sliceDoc(state.doc.line(start).from, state.doc.line(end - 1).to);
    const heading = isHeading(start) ? state.doc.line(start).text.replace(/^#+\s*/, '') : null;
    // A section is still unbounded if someone keeps one heading over forty pages, so there
    // is a ceiling as well as a boundary.
    return { heading, text: text.slice(0, 4000) };
  }

  /** Report word and character counts.
   *
   * Counting is proportional to the document, so it does not run on every keystroke of a
   * long note — a frame of lag in a number nobody is reading character by character costs
   * nothing, and the alternative is recounting fifty thousand words per letter typed.
   */
  #stats(now = false) {
    clearTimeout(this.statsTimer);
    const count = () => {
      const { state } = this.view;
      const { from, to } = state.selection.main;
      this.onStats?.(statsFor(state.doc.toString(), from === to ? '' : state.sliceDoc(from, to)));
    };
    // On opening a note, at once: the counts arrive with the page, not a beat after it.
    if (now) count(); else this.statsTimer = setTimeout(count, 120);
  }

  /**
   * A rename or move carried the open note (or its folder) somewhere else. The editor goes
   * with it, so the next save lands at the new path instead of recreating the old one.
   */
  followMove(from, to) {
    if (!this.path || !to) return;
    if (this.path === from) this.path = to;
    else if (this.path.startsWith(`${from}/`)) this.path = to + this.path.slice(from.length);
    else return;
    this.view.dom.dispatchEvent(new Event('integra:note-view-changed'));
  }

  #scheduleSave() {
    this.revision += 1;
    this.#state('saving');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.#save(), AUTOSAVE_MS);
  }

  /** Write any pending change now. Bound to Ctrl+S, and awaited before switching files. */
  async flush() {
    if (this.session) { await this.collab?.flush(); return; }
    if (!this.path || !this.writable || this.revision === this.savedRevision) return;
    clearTimeout(this.timer);
    this.timer = null;
    await this.#save();
    if (this.savedRevision < this.revision) throw new Error('Save or resolve this note before closing it.');
  }

  async #save() {
    if (!this.path || !this.writable) return;
    const revision = this.revision;
    try {
      const result = await this.vault.write(this.path, this.value);
      if (result.ok) {
        this.savedRevision = Math.max(this.savedRevision, revision);
        this.conflict = null;
        this.#state('saved');
        return;
      }
      // The file moved underneath us. Nothing is written and nothing is lost: the editor
      // still holds the text, and the conflict carries the disk copy so the choice can be
      // offered rather than made for them.
      this.conflict = result.conflict;
      this.#state('conflict');
    } catch (err) {
      this.#state('error', err.message);
    }
  }

  #state(state, detail) {
    this.onState?.(state, detail, this.conflict);
  }
}
