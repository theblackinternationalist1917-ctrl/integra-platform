/*
 * Settings → Keyboard shortcuts: every app action with its key, grouped as keys.js groups them,
 * each one editable, and a field that narrows the list.
 *
 * Click a key, press the new combination, and it is bound at once — saved to prefs and handed
 * to the live keymap through `integra:keys-changed`, which app.js answers. Escape cancels.
 * A combination another action already had is taken from it, so no key does two things, and the
 * page says which action lost it.
 *
 * These are the app's own shortcuts. The formatting keys inside the editor (⌘B, ⌘I…) belong
 * to CodeMirror's keymap and are not listed here.
 */
import { ACTIONS, DEFAULTS, normalize, comboOf, formatCombo, recording } from './keys.js';
import { el, section, row, button } from './settingRows.js';

/** A combination is a key plus, unless it is a function key, at least one modifier. */
const usable = (combo) => /\+/.test(combo) || /^f\d+$/.test(combo);
const GROUPS = [...new Set(ACTIONS.map((action) => action.group))];

export async function keysPage(prefs, platform) {
  const page = el('div', 'keys-settings');
  let bindings = normalize((await prefs.get()).keybindings);
  const shown = (id) => (bindings[id] ? formatCombo(bindings[id], platform) : 'None');
  const note = el('small', 'setting-note'); note.setAttribute('role', 'status');
  const find = el('input', 'key-find');
  Object.assign(find, { type: 'search', placeholder: 'Find a shortcut', spellcheck: false });
  find.setAttribute('aria-label', 'Find a shortcut');
  const groups = el('div');

  const save = async () => {
    await prefs.set({ keybindings: bindings });
    window.dispatchEvent(new CustomEvent('integra:keys-changed', { detail: bindings }));
    draw();
  };

  const record = (key, id) => {
    key.textContent = 'Press keys…';
    key.classList.add('is-recording');
    recording.active = true;
    const stop = () => { recording.active = false; window.removeEventListener('keydown', onKey, true); };
    const onKey = (event) => {
      if (['Shift', 'Control', 'Meta', 'Alt'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      stop();
      if (event.key === 'Escape') { draw(); return; }
      const combo = comboOf(event);
      if (!usable(combo)) { draw(); return; }
      const losing = ACTIONS.filter((other) => other.id !== id && bindings[other.id] === combo);
      for (const other of losing) bindings[other.id] = '';
      bindings[id] = combo;
      note.textContent = losing.length ? `${formatCombo(combo, platform)} was taken from “${losing.map((a) => a.label).join('”, “')}”, which now has none` : '';
      save();
    };
    window.addEventListener('keydown', onKey, true);
    // Leaving the button, or closing Settings mid-recording, must not leave every shortcut
    // switched off: removing a focused element does not reliably fire `blur`.
    // Only this button is restored, not the list redrawn: the click that caused the blur may
    // be on another row, and replacing that row mid-click would swallow it.
    const abandon = () => {
      if (!recording.active) return;
      stop();
      key.classList.remove('is-recording');
      key.textContent = shown(id);
    };
    key.addEventListener('blur', abandon, { once: true });
    key.closest('dialog')?.addEventListener('close', abandon, { once: true });
  };

  const draw = () => {
    const words = find.value.trim().toLowerCase();
    groups.replaceChildren();
    for (const group of GROUPS) {
      const rows = [];
      for (const { id, label } of ACTIONS.filter((action) => action.group === group)) {
        if (words && !`${label} ${shown(id)}`.toLowerCase().includes(words)) continue;
        const key = button(shown(id), () => record(key, id), 'key-combo');
        key.title = 'Click, then press the new shortcut';
        rows.push(row(label, null, key));
      }
      if (rows.length) groups.append(section(group, ...rows));
    }
    if (!groups.children.length) groups.append(el('p', null, 'No shortcut matches.'));
  };
  find.addEventListener('input', draw);

  const reset = button('Reset to defaults', () => { bindings = { ...DEFAULTS }; note.textContent = ''; save(); }, 'key-reset');
  draw();
  page.append(find, note, groups, reset);
  return page;
}
