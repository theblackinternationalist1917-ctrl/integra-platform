/*
 * One overlay for both "open a note" and "run a command".
 *
 * Obsidian ships these as two separate modals on two separate keys, and the cost of that is
 * that you have to know which one holds the thing you want before you start typing. Here
 * they are one list with one input: `>` at the front narrows to commands, and without it you
 * are searching notes. Both keys still work the way people expect — Ctrl+O opens it empty,
 * Ctrl+P opens it with the `>` already typed — so nothing has to be relearned, but a wrong
 * guess costs one character instead of a closed modal and a second shortcut.
 *
 * Sources are given as functions rather than arrays: the note list changes as the vault
 * does, and a palette holding a snapshot from startup is a palette that goes stale.
 */

import { rank } from './fuzzy.js';

const COMMAND_PREFIX = '>';
const HEADING_PREFIX = '#';

/** Which list the query is asking for. One input, three sources. */
const MODES = { NOTES: 'notes', COMMANDS: 'commands', HEADINGS: 'headings' };

import { el } from './dom.js';

/**
 * Text with the matched characters wrapped.
 *
 * Built node by node rather than as a string of markup — these are filenames out of
 * someone's vault, and `npm run check` forbids `innerHTML` in the renderer for this reason.
 */
function highlighted(text, matches, className) {
  const wrap = el('span', className);
  const hits = new Set(matches);
  let run = '';
  let runIsHit = false;

  const flush = () => {
    if (!run) return;
    wrap.appendChild(runIsHit ? el('mark', 'pal-hit', run) : document.createTextNode(run));
    run = '';
  };

  for (let i = 0; i < text.length; i += 1) {
    const hit = hits.has(i);
    if (hit !== runIsHit) {
      flush();
      runIsHit = hit;
    }
    run += text[i];
  }
  flush();
  return wrap;
}

export class Palette {
  /**
   * @param {object} sources
   *   `notes()` -> `[{path, title}]`, `commands()` -> `[{id, label, group, combo}]`,
   *   `openNote(path)`, `runCommand(id)`.
   * @param {object} keymap the shared Keymap, for its single Escape stack.
   */
  constructor(sources, keymap) {
    this.sources = sources;
    this.keymap = keymap;
    this.results = [];
    this.index = 0;
    this.releaseEscape = null;

    this.root = el('div', 'palette');
    this.root.hidden = true;
    this.root.addEventListener('mousedown', (event) => {
      // A click on the backdrop closes; a click on the panel must not, or selecting text in
      // the input would dismiss the thing you are typing into.
      if (event.target === this.root) this.close();
    });

    const panel = el('div', 'pal-panel');
    this.input = el('input', 'pal-input');
    this.input.type = 'text';
    this.input.spellcheck = false;
    this.input.setAttribute('aria-label', 'Search notes and commands');
    panel.appendChild(this.input);

    this.list = el('div', 'pal-list');
    this.list.setAttribute('role', 'listbox');
    panel.appendChild(this.list);

    this.empty = el('div', 'pal-empty', 'Nothing matches');
    this.empty.hidden = true;
    panel.appendChild(this.empty);

    this.hint = el('div', 'pal-hint');
    this.hint.appendChild(el('span', null, '↑↓ to move · ⏎ to open · esc to dismiss'));
    this.hint.appendChild(
      el('span', 'pal-hint-mode', `${COMMAND_PREFIX} commands · ${HEADING_PREFIX} headings`),
    );
    panel.appendChild(this.hint);

    this.root.appendChild(panel);
    document.body.appendChild(this.root);

    this.input.addEventListener('input', () => this.#render());
    this.input.addEventListener('keydown', (event) => this.#onKey(event));
  }

  get isOpen() {
    return !this.root.hidden;
  }

  /** @param {'notes'|'commands'|'headings'} mode */
  open(mode = MODES.NOTES) {
    // Reopening in another mode while already open should switch, not stack.
    this.input.value =
      mode === MODES.COMMANDS ? COMMAND_PREFIX
      : mode === MODES.HEADINGS ? HEADING_PREFIX
      : '';
    this.root.hidden = false;
    this.index = 0;
    this.#render();
    this.input.focus();
    // In command mode the caret goes *after* the `>`, never over it. Selecting the whole
    // value means the first character typed replaces the prefix, which drops you back to
    // searching notes without anything on screen saying so.
    if (mode !== MODES.NOTES) {
      const end = this.input.value.length;
      this.input.setSelectionRange(end, end);
    } else {
      this.input.select();
    }
    this.releaseEscape ??= this.keymap.pushEscape(() => this.close());
  }

  close() {
    if (!this.isOpen) return;
    this.root.hidden = true;
    this.releaseEscape?.();
    this.releaseEscape = null;
    this.sources.restoreFocus?.();
  }

  #query() {
    const raw = this.input.value;
    const prefix =
      raw.startsWith(COMMAND_PREFIX) ? MODES.COMMANDS
      : raw.startsWith(HEADING_PREFIX) ? MODES.HEADINGS
      : MODES.NOTES;
    const text = prefix === MODES.NOTES ? raw : raw.slice(1);
    return { mode: prefix, text: text.trim() };
  }

  #render() {
    const { mode, text } = this.#query();
    if (mode === MODES.COMMANDS) {
      this.results = rank(text, this.sources.commands(), (c) => `${c.group} ${c.label}`, {
        sort: (a, b) => a.label.localeCompare(b.label),
      });
    } else if (mode === MODES.HEADINGS) {
      // Document order, always. An outline sorted by anything else is not an outline, so
      // there is no tiebreak: `rank` is stable and leaves equal scores as it found them.
      this.results = rank(text, this.sources.headings(), (h) => h.text);
    } else {
      this.results = rank(text, this.sources.notes(), (n) => n.path, {
        paths: true,
        // With no query this is the whole vault, so the default order has to be useful:
        // most recently edited first, which is nearly always what is wanted.
        sort: (a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0) || a.path.localeCompare(b.path),
      });
    }

    this.index = Math.min(this.index, Math.max(0, this.results.length - 1));
    this.list.replaceChildren();
    this.empty.hidden = this.results.length > 0;
    this.hint.hidden = this.results.length === 0;

    // A cap, because an empty query over a large vault is every note and building ten
    // thousand rows to show eight of them is the slowest thing the app could do.
    for (const [i, result] of this.results.slice(0, 60).entries()) {
      this.list.appendChild(this.#row(result, i, mode));
    }
    this.#highlightSelection();
  }

  #row({ item, matches }, i, mode) {
    const row = el('div', 'pal-row');
    row.setAttribute('role', 'option');
    row.dataset.index = String(i);

    if (mode === MODES.HEADINGS) {
      // Depth as indentation: the part of a heading hierarchy that is worth seeing when the
      // only thing you are going to do with it is jump.
      row.dataset.level = String(item.level);
      row.appendChild(el('span', 'pal-level', '#'.repeat(item.level)));
      row.appendChild(highlighted(item.text, matches, 'pal-label'));
    } else if (mode === MODES.COMMANDS) {
      row.appendChild(el('span', 'pal-group', item.group));
      row.appendChild(el('span', 'pal-label', item.label));
      if (item.combo) row.appendChild(el('kbd', 'pal-combo', item.combo));
    } else {
      const cut = item.path.lastIndexOf('/') + 1;
      const shift = (list, base) => list.filter((m) => m >= base).map((m) => m - base);
      if (cut) {
        row.appendChild(highlighted(item.path.slice(0, cut - 1),
          matches.filter((m) => m < cut - 1), 'pal-dir'));
      }
      row.appendChild(highlighted(item.path.slice(cut).replace(/\.md$/, ''),
        shift(matches, cut), 'pal-label'));
    }

    row.addEventListener('mousemove', () => {
      if (this.index === i) return;
      this.index = i;
      this.#highlightSelection();
    });
    // `mousedown` rather than `click`: the input is about to lose focus either way, and
    // acting on the press keeps a fast click from landing after the overlay has closed.
    row.addEventListener('mousedown', (event) => {
      event.preventDefault();
      this.index = i;
      this.#choose();
    });
    return row;
  }

  #highlightSelection() {
    for (const row of this.list.children) {
      const on = Number(row.dataset.index) === this.index;
      row.dataset.selected = String(on);
      if (on) row.scrollIntoView({ block: 'nearest' });
    }
  }

  #move(delta) {
    const shown = Math.min(this.results.length, this.list.children.length);
    if (!shown) return;
    // Wrapping, so holding ↓ at the bottom returns to the top rather than dead-ending.
    this.index = (this.index + delta + shown) % shown;
    this.#highlightSelection();
  }

  #choose() {
    const chosen = this.results[this.index];
    if (!chosen) return;
    const { mode } = this.#query();
    this.close();
    if (mode === MODES.COMMANDS) this.sources.runCommand(chosen.item.id);
    else if (mode === MODES.HEADINGS) this.sources.goToLine(chosen.item.line);
    else this.sources.openNote(chosen.item.path);
  }

  #onKey(event) {
    switch (event.key) {
      case 'ArrowDown': event.preventDefault(); this.#move(1); break;
      case 'ArrowUp': event.preventDefault(); this.#move(-1); break;
      case 'Enter': event.preventDefault(); this.#choose(); break;
      // Ctrl+N / Ctrl+P move the selection too, which costs nothing and is muscle memory
      // for anyone who has used a terminal.
      case 'n': if (event.ctrlKey) { event.preventDefault(); this.#move(1); } break;
      case 'p': if (event.ctrlKey) { event.preventDefault(); this.#move(-1); } break;
      default: break;
    }
    // Escape is deliberately absent: it belongs to the keymap's one Escape stack, which this
    // overlay pushed onto when it opened. Handling it here as well is how overlays end up
    // closing in registration order instead of innermost-first.
  }
}
