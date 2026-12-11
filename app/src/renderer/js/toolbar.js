/*
 * The formatting bar.
 *
 * Every formatting button runs a command that already exists and is already on a key, so they add
 * no behaviour — they make the behaviour visible. That is most of its job: twelve shortcuts
 * were reachable only by knowing them, which this session's audit scored as the app's worst
 * heuristic alongside having no help at all.
 *
 * It sits on the chrome above the page rather than on the page, so the writing surface stays
 * a clean sheet. Each button carries its shortcut in the tooltip: the bar is the discoverable
 * route, and the key is the one you graduate to.
 *
 * The × at the far left is the one control here that is not formatting. It closes the note —
 * the command ⌘W already runs — and the centre column goes back to the mark. It is on the bar
 * because that is where the pointer is when the note is what you are done with.
 */

import {
  toggleBold, toggleItalic, toggleStrikethrough, toggleInlineCode,
  toggleTask, toggleQuote, toggleBullet, toggleNumbered, toggleHighlight, setHeading, insertLink,
  markdownKeymap,
} from './markdownCommands.js';
import { formatCombo, ACTIONS } from './keys.js';

const SVG = 'http://www.w3.org/2000/svg';

/*
 * Icons as path data, at 1.6 stroke on a 24 grid — the same rule as the properties card.
 * The letterforms for bold and italic are drawn rather than typed, so they do not change
 * shape with the UI font the way a `<b>B</b>` would.
 */
const ICONS = {
  close: ['M6 6l12 12', 'M18 6L6 18'],
  bold: ['M7 5h6a3.5 3.5 0 0 1 0 7H7z', 'M7 12h7a3.5 3.5 0 0 1 0 7H7z'],
  italic: ['M15 5h-4', 'M13 19H9', 'M14 5l-3 14'],
  strike: ['M5 12h14', 'M8.5 8a3.2 3.2 0 0 1 3.5-3c2 0 3.2 1 3.6 2.2', 'M15.5 16a3.2 3.2 0 0 1-3.5 3c-2 0-3.4-1-3.8-2.4'],
  code: ['M9 7l-5 5 5 5', 'M15 7l5 5-5 5'],
  link: ['M10.5 13.5a4 4 0 0 0 5.7 0l2.3-2.3a4 4 0 0 0-5.7-5.7l-1.3 1.3', 'M13.5 10.5a4 4 0 0 0-5.7 0l-2.3 2.3a4 4 0 0 0 5.7 5.7l1.3-1.3'],
  highlight: ['M4 19h16', 'M6.5 15.5l7-7 3.5 3.5-7 7h-3.5z', 'M12.5 6.5l3.5 3.5'],
  bullet: ['M9 7h11', 'M9 12h11', 'M9 17h11', 'M5 7h.01', 'M5 12h.01', 'M5 17h.01'],
  task: ['M4 5.5h16v13H4z', 'M8 12l2.5 2.5L16 9.5'],
  numbered: ['M10 7h10', 'M10 12h10', 'M10 17h10', 'M4.5 5.5l1-.5v4', 'M4 14.5c0-.8.6-1.2 1.2-1.2s1.2.4 1.2 1.1c0 .9-2.4 1.9-2.4 3.1h2.5'],
  quote: ['M9 7H6a2 2 0 0 0-2 2v3h5V7z', 'M19 7h-3a2 2 0 0 0-2 2v3h5V7z', 'M4 12c0 3 1.5 4.5 4 5', 'M14 12c0 3 1.5 4.5 4 5'],
  title: ['M4 6h16', 'M4 11h16', 'M4 16h9'],
  book: ['M12 7c-1.6-1.4-4-2-8-2v13c4 0 6.4.6 8 2', 'M12 7c1.6-1.4 4-2 8-2v13c-4 0-6.4.6-8 2', 'M12 7v13'],
  pencil: ['M5 19l1-4.5L15.5 5a2.1 2.1 0 0 1 3 3L9 17.5z', 'M13.5 7l3 3'],
  more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
};

function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'tb-icon');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name] ?? []) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

/**
 * The bar, left to right.
 *
 * Tooltips come from the keymap, never from a literal — see `COMBOS` below.
 */
const GROUPS = [
  [
    { id: 'h1', label: 'Heading 1', text: 'H1', run: setHeading(1) },
    { id: 'h2', label: 'Heading 2', text: 'H2', run: setHeading(2) },
    { id: 'h3', label: 'Heading 3', text: 'H3', run: setHeading(3) },
  ],
  [
    { id: 'bold', label: 'Bold', icon: 'bold', run: toggleBold },
    { id: 'italic', label: 'Italic', icon: 'italic', run: toggleItalic },
    { id: 'strike', label: 'Strikethrough', icon: 'strike', run: toggleStrikethrough },
    { id: 'highlight', label: 'Highlight', icon: 'highlight', run: toggleHighlight },
    { id: 'code', label: 'Code', icon: 'code', run: toggleInlineCode },
  ],
  [
    { id: 'bullet', label: 'Bullet list', icon: 'bullet', run: toggleBullet },
    { id: 'numbered', label: 'Numbered list', icon: 'numbered', run: toggleNumbered },
    { id: 'task', label: 'Task', icon: 'task', run: toggleTask },
    { id: 'quote', label: 'Quote', icon: 'quote', run: toggleQuote },
  ],
  [{ id: 'link', label: 'Link', icon: 'link', run: insertLink }],
];

/*
 * Each button's shortcut, looked up by the command it runs.
 *
 * Not a second table of combos. These keys live in `markdownKeymap`, and a label copied out
 * of it is a label that can disagree with it — which is the exact defect the old app shipped
 * and `npm run check` now exists to catch. Matching on the function itself means the tooltip
 * is the binding, or there is no tooltip.
 */
const COMBOS = new Map(markdownKeymap.map((b) => [b.run, b.key]));

/** `Mod-Shift-x` as CodeMirror spells it, in the form `formatCombo` reads. */
const asCombo = (key) => key.toLowerCase().replace(/^mod-/, 'ctrl-').split('-').join('+');

/*
 * The ×'s wording, taken from the action the keymap declares rather than typed twice — the
 * same reason the tooltips read `markdownKeymap` above. Its key arrives by `setCloseKey`, from
 * the live bindings, exactly as the reading toggle's does.
 */
const CLOSE_LABEL = ACTIONS.find((action) => action.id === 'closeTab')?.label ?? 'Close note';

/**
 * Build the bar into `host`.
 *
 * @param {HTMLElement} host
 * @param {object} options `{ getView(), platform, onReading(on), onTitleFormat(button), onClose() }`
 */
export function toolbar(host, { getView, platform = 'darwin', onReading, onTitleFormat, onNoteMenu, onClose }) {
  const bar = document.createElement('div');
  bar.className = 'toolbar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Formatting');

  /*
   * The ×, alone in the first column of the three — see `toolbar.css` for why that column is
   * its own and not the head of the formatting run. A `click`, like the two other buttons that
   * act on the note rather than on the selection: closing it does not need the cursor.
   */
  const start = document.createElement('div');
  start.className = 'tb-start';
  bar.appendChild(start);

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'tb-button';
  close.dataset.action = 'close';
  close.setAttribute('aria-label', CLOSE_LABEL);
  close.appendChild(icon('close'));
  let closeKey = '';
  const showClose = () => {
    close.title = closeKey ? `${CLOSE_LABEL} — ${closeKey}` : CLOSE_LABEL;
  };
  close.addEventListener('click', () => { onClose?.(); });
  showClose();
  start.appendChild(close);

  // The formatting buttons sit in the middle column of three, the reading toggle in the
  // last — see `toolbar.css` for the split.
  const groups = document.createElement('div');
  groups.className = 'tb-groups';
  bar.appendChild(groups);

  for (const [index, group] of GROUPS.entries()) {
    if (index > 0) {
      const rule = document.createElement('span');
      rule.className = 'tb-sep';
      groups.appendChild(rule);
    }
    for (const item of group) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tb-button';
      button.dataset.action = item.id;

      const key = COMBOS.get(item.run);
      button.title = key ? `${item.label} — ${formatCombo(asCombo(key), platform)}` : item.label;
      button.setAttribute('aria-label', item.label);

      if (item.text) {
        button.textContent = item.text;
        button.classList.add('tb-text');
      } else {
        button.appendChild(icon(item.icon));
      }

      // `mousedown` with the default prevented, not `click`: clicking a button would
      // otherwise take focus out of the editor first, and every one of these commands acts
      // on the selection that focus was holding.
      button.addEventListener('mousedown', (event) => {
        event.preventDefault();
        const view = getView();
        if (!view) return;
        item.run(view);
        view.focus();
      });

      // Keyboard activation emits click without mousedown (Enter / Space).
      button.addEventListener('click', (event) => {
        if (event.detail !== 0) return;
        const view = getView();
        if (!view) return;
        item.run(view);
        view.focus();
      });

      groups.appendChild(button);
    }
  }

  /*
   * Reading view, at the bar's right end, as Obsidian has it: the icon names where the click
   * takes you — a book while editing, a pencil while reading.
   */
  const end = document.createElement('div');
  end.className = 'tb-end';
  bar.appendChild(end);

  // Text layout belongs with the formatting commands; note actions sit beside the view toggle.
  const layout = document.createElement('button');
  layout.type = 'button';
  layout.className = 'tb-button tb-title';
  layout.title = 'Text layout';
  layout.setAttribute('aria-label', 'Text layout');
  layout.appendChild(icon('title'));
  layout.addEventListener('mousedown', (event) => event.preventDefault());
  layout.addEventListener('click', () => onTitleFormat?.(layout));
  groups.appendChild(layout);

  const read = document.createElement('button');
  read.type = 'button';
  read.className = 'tb-button tb-read';
  read.setAttribute('aria-label', 'Reading view');
  let reading = false;
  let key = '';
  const show = () => {
    read.replaceChildren(icon(reading ? 'pencil' : 'book'));
    read.title = `${reading ? 'Back to editing' : 'Reading view'}${key ? ` — ${key}` : ''}`;
    read.setAttribute('aria-pressed', String(reading));
    bar.classList.toggle('is-reading', reading);
  };
  const flip = () => {
    reading = !reading;
    show();
    return onReading?.(reading);
  };
  read.addEventListener('click', flip);
  show();
  end.appendChild(read);

  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'tb-button tb-more';
  more.title = 'Note actions';
  more.setAttribute('aria-label', 'Note actions');
  more.setAttribute('aria-haspopup', 'menu');
  more.appendChild(icon('more'));
  more.addEventListener('click', () => onNoteMenu?.(more));
  end.appendChild(more);

  host.appendChild(bar);
  return {
    /** The same switch as the button, for its keyboard shortcut. */
    toggleReading: flip,
    /** Its key, as the keymap currently has it, for the tooltip. */
    setKey(label) { key = label; show(); },
    /** The ×'s key, likewise — `closeTab` is its command, so its tooltip is ⌘W. */
    setCloseKey(label) { closeKey = label; showClose(); },
    setVisible(visible) {
      bar.hidden = !visible;
    },
  };
}
