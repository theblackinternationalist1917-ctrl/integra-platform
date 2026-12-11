/*
 * Pieces of Settings → AI for someone who has never set up an AI service: menus in place of typed
 * names, and sections that stay folded until they are wanted.
 */

const OTHER = '__other__';

/**
 * A menu of known choices, with "Other…" for anything else, which shows a field to type it into.
 * `value` reads and writes like an input's, so the form can treat it as one; writing it rebuilds
 * the menu from `choices()` (which depend on the service chosen). With no known choices the menu
 * is hidden and the field is all there is.
 */
export function picker(label, choices, { none = null, placeholder = 'Model name' } = {}) {
  const row = document.createElement('label'); row.textContent = label;
  const select = document.createElement('select'); select.setAttribute('aria-label', label);
  const other = document.createElement('input');
  Object.assign(other, { spellcheck: false, placeholder });
  other.setAttribute('aria-label', `${label}, typed`);
  row.append(select, other);
  const fill = (current) => {
    const list = choices();
    select.replaceChildren();
    const add = (value, text) => { const option = document.createElement('option'); option.value = value; option.textContent = text; select.append(option); };
    if (none !== null) add('', none);
    for (const [value, text] of list) add(value, text);
    add(OTHER, 'Other…');
    const known = (current === '' && none !== null) || list.some(([value]) => value === current);
    select.value = known ? current : OTHER;
    other.value = known ? '' : current;
    select.hidden = !list.length && none === null;
    other.hidden = select.value !== OTHER;
  };
  select.addEventListener('change', () => { other.hidden = select.value !== OTHER; if (!other.hidden) other.focus(); });
  fill('');
  return {
    row,
    get value() { return select.value === OTHER ? other.value.trim() : select.value; },
    set value(next) { fill(next ?? ''); },
  };
}

/** A section that folds: its title is always there, the rest shows when it is opened. */
export function section(title, nodes, open = false) {
  const box = document.createElement('details'); box.className = 'ai-section'; box.open = open;
  const head = document.createElement('summary'); head.textContent = title;
  box.append(head, ...nodes);
  return box;
}
