/*
 * The pieces every Settings page is built from (settings.css): a section, and the one-line row
 * inside it — what the setting is on the left, a quieter line under it if it needs one, and its
 * control on the right.
 */

import { el, plainError } from './dom.js';
export { el, plainError };

/** A labelled group of rows; with no title, rows alone. */
export function section(title, ...children) {
  const box = el('fieldset');
  if (title) box.append(el('legend', null, title));
  box.append(...children);
  return box;
}

/** One setting. A row holding a field or switch is its label, so a click anywhere reaches it. */
export function row(label, detail, control) {
  const labelled = control && /^(INPUT|SELECT)$/.test(control.tagName);
  const node = el(labelled ? 'label' : 'div', 'setting-row');
  const text = el('span', 'setting-text');
  text.append(el('span', null, label));
  if (detail) text.append(el('small', null, detail));
  node.append(text);
  if (control) node.append(control);
  return node;
}

/** An on/off switch (controls.css), told of each change. */
export function toggle(on, onChange) {
  const box = el('input', 'switch');
  box.type = 'checkbox';
  box.setAttribute('role', 'switch');
  box.checked = Boolean(on);
  box.addEventListener('change', () => onChange(box.checked, box));
  return box;
}

/** A menu of [value, text] choices, told of each change. */
export function choose(options, value, onChange) {
  const menu = el('select');
  for (const [v, text] of options) { const option = el('option', null, text); option.value = v; menu.append(option); }
  menu.value = value;
  menu.addEventListener('change', () => onChange(menu.value, menu));
  return menu;
}

export function button(label, action, className) {
  const node = el('button', className, label);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}
