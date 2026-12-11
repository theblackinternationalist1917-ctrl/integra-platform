/*
 * The buttons that name their key, redrawn from the live bindings. index.html's titles are
 * the defaults, and after a rebind they would advertise a key that no longer does anything.
 */
import { formatCombo } from './keys.js';

const BUTTONS = [['toggle-left', 'toggleLeftPanel'], ['toggle-right', 'toggleRightPanel'], ['new-note', 'newNote'], ['toggle-explorer', 'toggleExplorer'], ['assistant-expand', 'toggleAssistantView'], ['toggle-goals', 'toggleGoals'], ['toggle-curriculum', 'toggleCurriculum'], ['toggle-atlas', 'toggleAtlas'], ['toggle-news', 'toggleNews'], ['toggle-community', 'toggleCommunity'], ['toggle-browser', 'toggleBrowser'], ['toggle-assistant', 'toggleAssistantView'], ['tree-search', 'searchVault']];

export function keyHints({ keymap, platform, bar }) {
  /** An action's key as this Mac shows it, or '' when it has none. */
  const label = (id) => (keymap.bindings[id] ? formatCombo(keymap.bindings[id], platform) : '');
  const show = () => {
    for (const [id, action] of BUTTONS) {
      const el = document.getElementById(id);
      if (!el) continue;
      const name = el.title.split(' — ')[0];
      el.title = label(action) ? `${name} — ${label(action)}` : name;
    }
    bar.setKey(label('toggleReading'));
    bar.setCloseKey(label('closeTab'));
  };
  return { label, show };
}
