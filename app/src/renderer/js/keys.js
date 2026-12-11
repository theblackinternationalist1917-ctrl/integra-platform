/*
 * The keybinding registry.
 *
 * Four decisions, each arrived at because the alternative has a known failure:
 *
 * 1. Two structures, not one. ACTIONS carries labels and grouping for the settings UI;
 *    DEFAULTS maps id -> combo. Relabelling an action then cannot disturb a binding.
 * 2. Ctrl and Cmd collapse into one token. Every binding is cross-platform for free. The
 *    price is that they can never be bound differently, which for this app is the right
 *    trade and is stated here so it is a decision rather than an accident.
 * 3. A typing guard with an explicit exception list. Globals are suppressed while typing,
 *    except the few that must keep working inside the editor — panel toggles and zoom.
 * 4. A schema version. Saved bindings survive an action being renamed, instead of silently
 *    binding a key to nothing.
 *
 * Shortcuts a menu *advertises* must actually be bound; `assertAdvertised` exists because
 * the app this took its assignments from labelled four it never wired.
 */

export const SCHEMA = 1;

/** Set while Settings is recording a new shortcut, so the keys pressed do nothing else. */
export const recording = { active: false };

export const ACTIONS = [
  { id: 'toggleBothPanels', label: 'Toggle both panels', group: 'Panels' },
  { id: 'toggleLeftPanel', label: 'Toggle files', group: 'Panels' },
  { id: 'toggleRightPanel', label: 'Toggle assistant', group: 'Panels' },
  { id: 'openNetworks', label: 'Networks panel', group: 'Navigation' },
  { id: 'toggleGoals', label: 'Goals', group: 'Panels' },
  { id: 'toggleBrowser', label: 'Web browser', group: 'Panels' },
  { id: 'toggleAtlas', label: 'Atlas', group: 'Panels' },
  { id: 'toggleNews', label: 'News', group: 'Panels' },
  { id: 'toggleCommunity', label: 'Community', group: 'Panels' },
  { id: 'toggleCurriculum', label: 'Curriculum', group: 'Panels' },
  { id: 'focusPrompt', label: 'Focus the assistant', group: 'Assistant' },
  { id: 'toggleAssistantView', label: 'Expand the assistant', group: 'Assistant' },
  { id: 'newNote', label: 'New note', group: 'Notes' },
  { id: 'newDocument', label: 'New document', group: 'Notes' },
  { id: 'newSpreadsheet', label: 'New spreadsheet', group: 'Notes' },
  { id: 'newPresentation', label: 'New presentation', group: 'Notes' },
  { id: 'present', label: 'Present as slides', group: 'Notes' },
  { id: 'toggleMedia', label: 'Show attachments folder', group: 'Files' },
  { id: 'cyclePalette', label: 'Toggle light and dark', group: 'View' },
  { id: 'toggleReading', label: 'Toggle reading view', group: 'View' },
  { id: 'saveNow', label: 'Save now', group: 'Notes' },
  { id: 'exportPdf', label: 'Export to PDF…', group: 'Notes' },
  { id: 'quickOpen', label: 'Quick open', group: 'Navigation' },
  { id: 'commandPalette', label: 'Command palette', group: 'Navigation' },
  { id: 'outline', label: 'Go to heading', group: 'Navigation' },
  { id: 'closeTab', label: 'Close note', group: 'Navigation' },
  { id: 'showHome', label: 'Home', group: 'Navigation' },
  { id: 'toggleExplorer', label: 'File explorer', group: 'Navigation' },
  { id: 'searchVault', label: 'Search notes', group: 'Navigation' },
  { id: 'openSettings', label: 'Settings', group: 'App' },
  { id: 'zoomIn', label: 'Zoom in', group: 'View' },
  { id: 'zoomOut', label: 'Zoom out', group: 'View' },
];

export const DEFAULTS = {
  toggleBothPanels: 'shift+tab',
  toggleLeftPanel: 'shift+q',
  toggleRightPanel: 'shift+e',
  // Like Q and E: a bare Shift key, so it is off while typing and a capital G still types.
  openNetworks: 'shift+i',
  toggleGoals: 'shift+g',
  toggleCurriculum: 'shift+c',
  toggleBrowser: 'shift+w',
  toggleAtlas: 'shift+a',
  toggleNews: 'shift+h',
  toggleCommunity: 'shift+u',
  focusPrompt: 'ctrl+shift+a',
  // Bare Shift keys like Q, E and G: off while typing, so capitals still type.
  toggleAssistantView: 'shift+v',
  newNote: 'shift+n',
  newDocument: 'shift+d',
  newSpreadsheet: 'shift+s',
  newPresentation: 'shift+p',
  // PowerPoint's "play from start"; here it plays from the slide the cursor is on.
  present: 'ctrl+shift+enter',
  toggleMedia: 'ctrl+shift+m',
  cyclePalette: 'ctrl+shift+t',
  // Obsidian's is ⌘E, which here is inline code.
  toggleReading: 'ctrl+shift+e',
  // Autosave already handles persistence, but people press this regardless, and a key that
  // does nothing reads as a bug. It flushes the pending write immediately.
  saveNow: 'ctrl+s',
  // ⌘P, print's key everywhere else, is the command palette here, as in Obsidian.
  exportPdf: 'ctrl+shift+p',
  quickOpen: 'ctrl+o',
  commandPalette: 'ctrl+p',
  outline: 'ctrl+shift+o',
  closeTab: 'ctrl+w',
  showHome: 'ctrl+shift+h',
  toggleExplorer: 'shift+f',
  searchVault: 'ctrl+shift+f',
  openSettings: 'ctrl+,',
  zoomIn: 'ctrl+=',
  zoomOut: 'ctrl+-',
};

/*
 * Stay live while typing. Everything else is suppressed inside an input or the editor.
 *
 * The guard exists for the single-key and Shift bindings, which would otherwise eat
 * characters mid-word. A Mod chord cannot collide with typing, and suppressing one is worse
 * than useless: quick open and the command palette are reached *from* the editor, which is
 * where the cursor almost always is, so a guarded `Ctrl+O` is a key that never works.
 */
const ALWAYS_LIVE = new Set([
  'toggleBothPanels', 'saveNow', 'zoomIn', 'zoomOut',
  'quickOpen', 'commandPalette', 'outline', 'closeTab', 'showHome', 'toggleReading', 'searchVault', 'exportPdf', 'present',
]);

const LABELS = {
  arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓',
  ' ': 'Space', escape: 'Esc', enter: '⏎', tab: '⇥',
};

/** An event as a canonical combo string: modifiers in fixed order, then the key. */
export function comboOf(event) {
  const parts = [];
  if (event.altKey) parts.push('alt');
  if (event.ctrlKey || event.metaKey) parts.push('ctrl');
  if (event.shiftKey) parts.push('shift');
  const key = String(event.key || '').toLowerCase();
  if (!['alt', 'control', 'meta', 'shift'].includes(key)) parts.push(key);
  return parts.join('+');
}

/** For display: `ctrl+shift+a` -> `⌘⇧A` on mac, `Ctrl+Shift+A` elsewhere. */
export function formatCombo(combo, platform = 'darwin') {
  const mac = platform === 'darwin';
  return combo
    .split('+')
    .map((part) => {
      if (part === 'ctrl') return mac ? '⌘' : 'Ctrl';
      if (part === 'shift') return mac ? '⇧' : 'Shift';
      if (part === 'alt') return mac ? '⌥' : 'Alt';
      return LABELS[part] || part.toUpperCase();
    })
    .join(mac ? '' : '+');
}

/** Is the event coming from somewhere the user is typing? */
export function isTypingTarget(target) {
  if (!target || !(target instanceof Element)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  const role = target.getAttribute?.('role');
  if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
  // A note in reading view is not being typed into, so single keys like Shift+Q reach it.
  return Boolean(target.closest?.('.editor:not(.is-reading), [contenteditable="true"]'));
}

/** Fill gaps from defaults and drop ids that no longer exist. */
export function normalize(saved) {
  const out = {};
  for (const { id } of ACTIONS) out[id] = saved?.[id] ?? DEFAULTS[id];
  return out;
}

export class Keymap {
  constructor({ platform = 'darwin', bindings = DEFAULTS } = {}) {
    this.platform = platform;
    this.bindings = normalize(bindings);
    this.handlers = new Map();
    /** Overlays that own Escape, innermost last — one stack, not a listener per overlay. */
    this.escapeStack = [];
    this.onKeyDown = this.onKeyDown.bind(this);
  }

  on(id, fn) {
    this.handlers.set(id, fn);
    return this;
  }

  /** Push an Escape handler; returns a function that removes exactly this one. */
  pushEscape(fn) {
    this.escapeStack.push(fn);
    return () => {
      const i = this.escapeStack.indexOf(fn);
      if (i !== -1) this.escapeStack.splice(i, 1);
    };
  }

  /**
   * Every combo the UI claims somewhere must exist here. Called by the check script so a
   * menu can never advertise a shortcut that was never wired.
   */
  assertAdvertised(advertised) {
    const bound = new Set(Object.values(this.bindings));
    const missing = advertised.filter((combo) => !bound.has(combo));
    if (missing.length) {
      throw new Error(`advertised but unbound: ${missing.join(', ')}`);
    }
  }

  attach(target = window) {
    target.addEventListener('keydown', this.onKeyDown, true);
    return () => target.removeEventListener('keydown', this.onKeyDown, true);
  }

  onKeyDown(event) {
    if (recording.active) return;
    // One Escape stack, innermost first, so ordering is a property of the stack rather
    // than of which overlay happened to register its listener first.
    if (event.key === 'Escape' && this.escapeStack.length) {
      event.preventDefault();
      this.escapeStack[this.escapeStack.length - 1]();
      return;
    }

    const combo = comboOf(event);
    const id = Object.keys(this.bindings).find((key) => this.bindings[key] === combo);
    if (!id) return;
    if (isTypingTarget(event.target) && !ALWAYS_LIVE.has(id)) return;
    // A spreadsheet or a Word document uses Shift-Tab itself (back a cell, out a list level).
    if (id === 'toggleBothPanels' && event.target.closest?.('[data-owns-tab]')) return;

    const handler = this.handlers.get(id);
    if (!handler) return;
    event.preventDefault();
    event.stopPropagation();
    handler(event);
  }
}
