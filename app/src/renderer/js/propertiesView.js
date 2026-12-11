/*
 * The properties card's DOM: rows of type, key and value, built from parsed entries.
 *
 * Split from `properties.js` so this file knows nothing about CodeMirror and that one knows
 * nothing about markup. It builds elements and calls back; it never reads or writes the
 * document.
 *
 * No `innerHTML` anywhere — `npm run check` fails the build on it, and this is exactly the
 * place the rule is for: every value here came out of a file that may well have been pasted
 * off the web.
 */

import { TYPES } from './frontmatter.js';
import * as vocabulary from './vocabulary.js';
import { el } from './dom.js';

/*
 * Suggestions come from a native `<datalist>`.
 *
 * It is the platform's own combobox: keyboard navigation, filtering as you type and a menu
 * that behaves like every other menu, for the cost of one element and an id. The same
 * reasoning as the `<select>` behind the type icon — the browser already has this.
 */
let listId = 0;

/** Attach a datalist of `options` to `input`, or do nothing when there is nothing to offer. */
function suggest(input, options) {
  if (!options.length) return null;
  const list = el('datalist');
  listId += 1;
  list.id = `prop-suggest-${listId}`;
  for (const option of options) {
    const item = document.createElement('option');
    item.value = option;
    list.appendChild(item);
  }
  input.setAttribute('list', list.id);
  return list;
}

/*
 * Icons as path data. Single paths at 1.6 stroke on a 24 grid, per the visual system — an
 * icon package would be a dependency for what is eleven strings.
 */
const ICONS = {
  [TYPES.TEXT]: ['M4 7h16', 'M4 12h10', 'M4 17h13'],
  [TYPES.NUMBER]: ['M7 4 5 20', 'M15 4l-2 16', 'M3.5 9h17', 'M2.5 15h17'],
  [TYPES.BOOLEAN]: ['M4 5.5h16v13H4z', 'M8 12l2.5 2.5L16 9.5'],
  [TYPES.DATE]: ['M4 6h16v14H4z', 'M8 3v4', 'M16 3v4', 'M4 10.5h16'],
  [TYPES.LIST]: ['M3.5 12.5 12 4h7.5v7.5L11 20z', 'M16 8h.01'],
  plus: ['M12 5v14', 'M5 12h14'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  code: ['M9 7l-5 5 5 5', 'M15 7l5 5-5 5'],
};

const SVG = 'http://www.w3.org/2000/svg';

/** An icon element. Stroked, never filled, and inheriting `currentColor`. */
function icon(name, className = 'prop-icon') {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name] ?? ICONS[TYPES.TEXT]) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

/** Commit on Enter, abandon on Escape. The two keys everyone already expects here. */
function onCommit(input, commit, revert) {
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      input.blur(); // blur commits, so there is one commit path rather than two
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation(); // this Escape closes an edit, it does not close the panel
      revert();
      input.blur();
    }
  });
  input.addEventListener('blur', commit);
}

/** A text-ish value: text, number, or an ISO date. */
function scalarInput(entry, callbacks) {
  const input = el('input', 'prop-value prop-input');
  input.type = 'text';
  input.value = String(entry.value ?? '');
  input.placeholder = 'Empty';
  input.spellcheck = false;

  // A date that no longer parses is flagged rather than corrected. Rewriting what someone
  // typed into a guess at what they meant is how metadata quietly goes wrong.
  const validate = () => {
    const bad = entry.type === TYPES.DATE && input.value.trim() !== ''
      && !/^\d{4}-\d{2}-\d{2}$/.test(input.value.trim());
    input.classList.toggle('is-invalid', bad);
    input.title = bad ? 'Expected a date as YYYY-MM-DD' : '';
  };
  validate();
  input.addEventListener('input', validate);

  onCommit(
    input,
    () => callbacks.setValue(entry, input.value),
    () => { input.value = String(entry.value ?? ''); validate(); },
  );

  const list = suggest(input, vocabulary.valuesFor(entry.key, [entry.value]));
  if (!list) return input;
  // The datalist has to be in the document, so the input and it travel together.
  const wrap = el('span', 'prop-value prop-field');
  input.className = 'prop-input';
  wrap.append(input, list);
  return wrap;
}

/** A boolean: a real checkbox, drawn by `properties.css` rather than by the platform. */
function booleanInput(entry, callbacks) {
  const label = el('label', 'prop-value prop-check');
  const input = el('input');
  input.type = 'checkbox';
  input.checked = entry.value === true || String(entry.value).toLowerCase() === 'true';
  input.addEventListener('change', () => callbacks.setValue(entry, input.checked));
  label.appendChild(input);
  label.appendChild(el('span', 'prop-check-box'));
  return label;
}

/** A list: one chip per item, each removable, with a field to add another. */
function listInput(entry, callbacks) {
  const wrap = el('div', 'prop-value prop-chips');
  const items = Array.isArray(entry.value) ? entry.value : [];

  items.forEach((item, index) => {
    const chip = el('span', 'prop-chip');
    chip.appendChild(el('span', 'prop-chip-text', String(item)));
    const remove = el('button', 'prop-chip-x');
    remove.type = 'button';
    remove.title = `Remove ${item}`;
    remove.setAttribute('aria-label', `Remove ${item}`);
    remove.appendChild(icon('close', 'prop-icon prop-icon-sm'));
    remove.addEventListener('click', () => {
      callbacks.setValue(entry, items.filter((_, i) => i !== index));
    });
    chip.appendChild(remove);
    wrap.appendChild(chip);
  });

  const input = el('input', 'prop-chip-input');
  input.type = 'text';
  input.placeholder = items.length ? '' : 'Empty';
  input.spellcheck = false;
  // Tags already on this row are filtered out — offering one that is a chip to the left is
  // a suggestion that cannot be taken.
  const suggestions = suggest(input, vocabulary.valuesFor(entry.key, items));
  const add = () => {
    const parts = input.value.split(',').map((p) => p.trim()).filter(Boolean);
    input.value = '';
    if (parts.length) callbacks.setValue(entry, [...items, ...parts]);
  };
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      add();
    } else if (event.key === 'Backspace' && input.value === '' && items.length) {
      // Backspace on an empty field removes the last chip, which is what every tag field
      // that feels right does.
      event.preventDefault();
      callbacks.setValue(entry, items.slice(0, -1));
    }
  });
  input.addEventListener('blur', add);
  wrap.appendChild(input);
  if (suggestions) wrap.appendChild(suggestions);
  return wrap;
}

const CONTROLS = {
  [TYPES.TEXT]: scalarInput,
  [TYPES.NUMBER]: scalarInput,
  [TYPES.DATE]: scalarInput,
  [TYPES.BOOLEAN]: booleanInput,
  [TYPES.LIST]: listInput,
};

/**
 * The type selector, sitting behind the icon.
 *
 * A native `<select>` laid transparently over the icon: it gets keyboard access, the
 * platform's own menu and no dependency, while the icon is what is actually seen.
 */
function typeControl(entry, callbacks) {
  const wrap = el('span', 'prop-type');
  wrap.appendChild(icon(entry.type));
  const select = el('select', 'prop-type-select');
  select.title = `Type: ${entry.type}`;
  for (const type of Object.values(TYPES)) {
    const option = el('option', null, type);
    option.value = type;
    if (type === entry.type) option.selected = true;
    select.appendChild(option);
  }
  select.addEventListener('change', () => callbacks.setType(entry, select.value));
  wrap.appendChild(select);
  return wrap;
}

/** The key, editable in place, because a typo in a property name is common and cheap. */
function keyInput(entry, callbacks) {
  const input = el('input', 'prop-key');
  input.type = 'text';
  input.value = entry.key;
  input.spellcheck = false;
  onCommit(
    input,
    () => {
      const next = input.value.trim();
      if (!next || next === entry.key) { input.value = entry.key; return; }
      callbacks.rename(entry, next);
    },
    () => { input.value = entry.key; },
  );
  return input;
}

function row(entry, callbacks) {
  const node = el('div', 'prop-row');
  // The key identifies the row across a rebuild, which is how focus is put back after an
  // edit redraws the card — see `refocus` in `properties.js`.
  node.dataset.key = entry.key;
  node.appendChild(typeControl(entry, callbacks));
  node.appendChild(keyInput(entry, callbacks));
  node.appendChild((CONTROLS[entry.type] ?? scalarInput)(entry, callbacks));

  const remove = el('button', 'prop-row-x');
  remove.type = 'button';
  remove.title = `Delete ${entry.key}`;
  remove.setAttribute('aria-label', `Delete ${entry.key}`);
  remove.appendChild(icon('close', 'prop-icon prop-icon-sm'));
  remove.addEventListener('click', () => callbacks.remove(entry));
  node.appendChild(remove);
  return node;
}

/**
 * Build the whole card.
 *
 * @param {Array} entries parsed frontmatter entries
 * @param {object} callbacks `{setValue, setType, rename, remove, add, showSource}`
 */
export function buildCard(entries, callbacks) {
  const card = el('div', 'properties');

  const head = el('div', 'prop-head');
  head.appendChild(el('span', 'prop-title', 'Properties'));
  head.appendChild(el('span', 'prop-count', String(entries.length)));
  const source = el('button', 'prop-source');
  source.type = 'button';
  source.title = 'Edit as YAML';
  source.setAttribute('aria-label', 'Edit as YAML');
  source.appendChild(icon('code', 'prop-icon prop-icon-sm'));
  source.addEventListener('click', callbacks.showSource);
  head.appendChild(source);
  card.appendChild(head);

  const body = el('div', 'prop-rows');
  for (const entry of entries) body.appendChild(row(entry, callbacks));
  card.appendChild(body);

  const add = el('button', 'prop-add');
  add.type = 'button';
  add.appendChild(icon('plus', 'prop-icon prop-icon-sm'));
  add.appendChild(el('span', null, 'Add property'));
  add.addEventListener('click', () => {
    const name = el('input', 'prop-key prop-add-input');
    name.type = 'text';
    name.placeholder = 'Property name';
    name.spellcheck = false;
    // The names this vault already uses, which is what stops a vault drifting into `tag`,
    // `tags` and `Tags` all meaning the same thing.
    const known = suggest(name, vocabulary.keys().filter((k) => !entries.some((e) => e.key === k)));
    add.replaceWith(name);
    if (known) name.after(known);
    name.focus();
    onCommit(
      name,
      () => {
        const key = name.value.trim().replace(/[:\s]+/g, '_');
        // Replacing the field with the button again keeps the card's height steady whether
        // or not anything was typed; a committed name is redrawn from the document anyway.
        known?.remove();
        name.replaceWith(add);
        if (key) callbacks.add(key);
      },
      () => { name.value = ''; },
    );
  });
  card.appendChild(add);

  return card;
}
