/*
 * Note text and title layout, independently remembered from the formatting bar.
 *
 * The choices are data attributes on the root and the look is all CSS (markdownExtras.css), so
 * applying them is the same call at launch and on every change.
 */
import { menu } from './contextMenu.js';
import { LAYOUT_OPTIONS, cleanLayout, applyLayout } from './textLayout.js';

/** `prefs` is window.integra.prefs. Returns `load(saved)` for launch and `open(button)` for the bar. */
export function titleFormat(prefs) {
  const formats = { text: cleanLayout(), title: cleanLayout(null, 'title') };
  let scope = 'text';
  for (const key of ['text', 'title']) applyLayout(formats[key], key);
  const open = (button) => {
    const { left, bottom } = button.getBoundingClientRect();
    const entries = ['text', 'title'].map(value => ({
      label: value === 'text' ? 'Note text' : 'Title', checked: scope === value,
      run() { scope = value; open(button); },
    }));
    for (const [key, [heading, choices]] of Object.entries(LAYOUT_OPTIONS)) {
      if (entries.length) entries.push('-');
      entries.push({ label: heading, disabled: true, run() {} });
      for (const [value, label] of choices) {
        entries.push({
          label, checked: formats[scope][key] === value,
          run() {
            formats[scope] = { ...formats[scope], [key]: value };
            applyLayout(formats[scope], scope);
            prefs.set({ [`${scope}Format`]: formats[scope] });
            open(button); // stay open: a layout is usually two or three changes
          },
        });
      }
    }
    menu(left, bottom + 4, entries);
  };
  return { open, load(title, text) {
    formats.title = cleanLayout(title, 'title'); formats.text = cleanLayout(text);
    for (const key of ['text', 'title']) applyLayout(formats[key], key);
  } };
}
