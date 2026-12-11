/*
 * Settings → Editor: how notes are edited. The options are saved as one object (prefs.editor)
 * and handed to the open editor (app.js) through `integra:editor-options` the moment they change.
 */
import { section, row, toggle, choose } from './settingRows.js';

/** Each switch: its key, its label, the line under it if it needs one, and its default. */
const SWITCHES = [
  ['readable', 'Page width', 'Limit text to a readable column', true],
  ['lineNumbers', 'Line numbers', null, false],
  ['spellcheck', 'Spellcheck', null, true],
  ['vim', 'Vim keybindings', null, false],
];

export async function editorPage(prefs) {
  const options = { ...(await prefs.get()).editor };
  const save = () => {
    prefs.set({ editor: options });
    window.dispatchEvent(new CustomEvent('integra:editor-options', { detail: options }));
  };
  const mode = choose([['preview', 'Formatted text'], ['source', 'Markdown source']], options.source ? 'source' : 'preview', (value) => {
    options.source = value === 'source'; save();
  });
  const rows = [row('Editing mode', 'Display formatted text or Markdown syntax', mode)];
  for (const [key, label, detail, fallback] of SWITCHES) {
    rows.push(row(label, detail, toggle(options[key] ?? fallback, (on) => { options[key] = on; save(); })));
  }
  return section(null, ...rows);
}
