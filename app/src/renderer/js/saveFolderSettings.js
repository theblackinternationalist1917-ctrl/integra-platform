/*
 * Settings → Vaults → Saving: the folder pages saved from the web browser go to, and the folder news items saved as
 * notes go to. Each is a folder inside whichever vault is open (saveFolders.js in main checks it); left empty, web
 * pages ask each time and news goes to News.
 */
import { section, row, el, button, plainError } from './settingRows.js';

const FIELDS = [
  ['webSaveFolder', 'Web pages', 'Saved from the browser', 'Ask each time'],
  ['newsSaveFolder', 'News', 'Items saved as notes', 'News'],
];

export async function saveFoldersSection(integra, say) {
  const prefs = await integra.prefs.get().catch(() => ({}));
  const rows = FIELDS.map(([key, label, detail, placeholder]) => {
    const input = el('input', 'save-folder');
    Object.assign(input, { type: 'text', spellcheck: false, placeholder, value: prefs[key] || '' });
    input.setAttribute('aria-label', `${label} folder`);
    const store = async (value) => {
      try { const saved = await integra.prefs.set({ [key]: value }); input.value = saved[key] || ''; say(input.value ? `${label} save to ${input.value}` : `${label}: ${placeholder.toLowerCase()}`); }
      catch (e) { say(plainError(e)); input.value = prefs[key] || ''; }
    };
    input.addEventListener('change', () => store(input.value));
    const pick = button('Choose…', async () => {
      try { const folder = await integra.prefs.pickFolder(); if (folder !== null) { input.value = folder; await store(folder); } } catch (e) { say(plainError(e)); }
    }, 'save-folder-pick');
    const control = el('span', 'save-folder-control'); control.append(input, pick);
    return row(label, detail, control);
  });
  return section('Saving', ...rows);
}
