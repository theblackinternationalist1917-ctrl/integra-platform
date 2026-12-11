/*
 * Initial renderer startup: loads saved preferences, applies theme/fonts/layout, caches
 * the resolved background for boot.js, opens the last vault, and handles launcher intents.
 */
import { normalize } from './keys.js';
import { applyLook } from './looks.js';
import { applyFonts, applyReplies, applyLogo } from './appearanceSettings.js';
import { opensInViewer } from './mediaTypes.js';
import { applyModuleStrip } from './moduleStrip.js';

export async function startApp({
  api, keymap, showKeys, editor, layout, openVault, setEmptyState, assistant, tree,
}) {
  const prefs = await api.prefs.get();
  if (prefs.keybindings) { keymap.bindings = normalize(prefs.keybindings); showKeys(); }
  if (prefs.editor) editor.setOptions(prefs.editor);
  if (prefs.leftWidth) document.documentElement.style.setProperty('--left-width', prefs.leftWidth);
  if (prefs.rightWidth) document.documentElement.style.setProperty('--right-width', prefs.rightWidth);
  applyLook(prefs);
  applyModuleStrip(prefs.moduleStrip);
  applyFonts(prefs.fonts);
  layout.load(prefs.titleFormat, prefs.textFormat);
  applyReplies(prefs.replies);
  applyLogo(prefs.logo);
  // Cache the resolved background for the pre-paint script on the next launch.
  localStorage.setItem(
    'integra:bg',
    getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
  );

  const { last, openOnStart, intent } = await api.vault.recent();
  if (last) await openVault(last);
  else setEmptyState('no-vault');

  // Built by the launcher's Auto before this window opened: say what was made, open the index.
  if (last && intent?.type === 'built') {
    const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const folders = new Set(
      intent.created.flatMap((f) => f.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))),
    );
    assistant.bubble(
      'system',
      `The assistant built ${intent.name}: ${count(intent.created.length, 'file')}`
        + (folders.size ? ` and ${count(folders.size, 'folder')}.` : '.'),
    );
    if (intent.first) await tree.onOpen(intent.first).catch(() => {});
  }
  if (openOnStart) {
    await (opensInViewer(openOnStart) ? tree.onOpenFile(openOnStart) : tree.onOpen(openOnStart))
      .catch(() => setEmptyState('no-note'));
  }
}
