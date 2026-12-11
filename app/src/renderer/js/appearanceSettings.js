/*
 * Settings → Appearance: the theme, the layout, the logo, how replies look, and the three fonts. Each applies
 * the moment it changes; there is nothing to confirm about a look you can already see. How notes
 * are edited is Settings → Editor (editorSettings.js).
 *
 * Fonts are system faces only. The app bundles none yet (assets/fonts/README.md), so every
 * choice here is one the Mac already has, and each stack ends in a generic family so a
 * missing face degrades to its own kind rather than to Times.
 */
import { THEMES, LAYOUTS, DENSITIES, TREE_STYLES, setTreeStyle, currentTheme, isDark, setTheme, setMode, setLayout, setDensity } from './looks.js';
import { section, row, choose } from './settingRows.js';
import { applyModuleStrip } from './moduleStrip.js';

const SERIF = ['Palatino', "Palatino, 'Palatino Linotype', serif"],
  GEORGIA = ['Georgia', 'Georgia, serif'],
  NEW_YORK = ['New York', "ui-serif, 'New York', Georgia, serif"],
  CHARTER = ['Charter', "Charter, 'Bitstream Charter', Georgia, serif"],
  BASKERVILLE = ['Baskerville', 'Baskerville, Georgia, serif'],
  SYSTEM = ['San Francisco', "-apple-system, system-ui, 'Helvetica Neue', sans-serif"],
  AVENIR = ['Avenir Next', "'Avenir Next', Avenir, system-ui, sans-serif"],
  HELVETICA = ['Helvetica Neue', "'Helvetica Neue', Helvetica, Arial, sans-serif"];

/** Each font slot: its custom property, its label, and what `default` means for it. */
const SLOTS = {
  ui: { prop: '--font-ui', label: 'Interface', fallback: 'Iowan Old Style',
    faces: [SERIF, GEORGIA, NEW_YORK, CHARTER, BASKERVILLE, SYSTEM, AVENIR, HELVETICA] },
  prose: { prop: '--font-prose', label: 'Writing', fallback: 'Same as interface',
    faces: [SERIF, GEORGIA, NEW_YORK, CHARTER, BASKERVILLE, SYSTEM, AVENIR, HELVETICA] },
  mono: { prop: '--font-mono', label: 'Code', fallback: 'SF Mono',
    faces: [['Menlo', 'Menlo, monospace'], ['Monaco', 'Monaco, monospace'], ['Courier', "'Courier New', Courier, monospace"]] },
};

/**
 * Put the chosen fonts on the root, and cache the stacks for boot.js so the next launch
 * paints in them from the first frame. A name this build does not offer falls back to the
 * default rather than to whatever string was stored.
 */
export function applyFonts(fonts = {}) {
  const root = document.documentElement, stacks = {};
  for (const [slot, { prop, faces }] of Object.entries(SLOTS)) {
    const stack = faces.find(([name]) => name === fonts[slot])?.[1];
    if (stack) { root.style.setProperty(prop, stack); stacks[prop] = stack; }
    else root.style.removeProperty(prop);
  }
  try { localStorage.setItem('integra:fonts', JSON.stringify(stacks)); } catch { /* this session only */ }
  // Another face, other line heights: the title refits and the editor measures again.
  window.dispatchEvent(new Event('integra:title-layout'));
}

/** How the assistant's replies look: plain text revealed smoothly (the default), or bubbles. */
export function applyReplies(style) {
  if (style === 'bubbles') document.documentElement.dataset.replies = 'bubbles';
  else delete document.documentElement.dataset.replies;
}

/** Which mark the app shows: the Integra logo, or the emblem. Cached for boot.js and the launcher. */
export function applyLogo(logo) {
  if (logo === 'emblem') document.documentElement.dataset.logo = 'emblem';
  else delete document.documentElement.dataset.logo;
  try { localStorage.setItem('integra:logo', logo === 'emblem' ? 'emblem' : ''); } catch { /* this session only */ }
}

/** One look as a button: a miniature drawn by `draw`, and its name. One of a set is pressed. */
function drawn(list, isCurrent, draw, pick) {
  const choices = document.createElement('div'); choices.className = 'theme-choices';
  for (const item of list) {
    const choice = document.createElement('button'); choice.type = 'button'; choice.className = 'theme-choice';
    choice.dataset.choice = item.id;
    const swatch = document.createElement('span'); swatch.className = 'theme-swatch';
    draw(swatch, item); swatch.append(document.createElement('i'));
    choice.append(swatch, item.name);
    choice.addEventListener('click', () => {
      pick(item);
      for (const b of choices.children) b.setAttribute('aria-pressed', String(b === choice));
    });
    choice.setAttribute('aria-pressed', String(isCurrent(item)));
    choices.append(choice);
  }
  return choices;
}

/** The Appearance page; `prefs` is window.integra.prefs. */
export async function appearancePage(prefs) {
  // Each theme in its own colours, in the mode that is on: chrome either side, its page between.
  const swatches = new Map();
  const paint = (swatch, theme) => {
    for (const [key, value] of Object.entries(theme[isDark() ? 'dark' : 'light'])) swatch.style.setProperty(`--${key}`, value);
    swatch.dataset.finish = theme.finish || 'flat';
    swatch.dataset.theme = theme.id;
    swatches.set(theme.id, swatch);
  };
  const themes = document.createElement('div'); themes.className = 'theme-families';
  for (const [name, finish] of [['Original', [undefined]], ['Metallic', ['metallic']], ['Signature', ['lacquer', 'circuit']]]) {
    const group = document.createElement('div'); group.className = 'theme-family';
    group.setAttribute('role', 'group'); group.setAttribute('aria-label', name + ' themes');
    const heading = document.createElement('h4'); heading.textContent = name;
    group.append(heading, drawn(THEMES.filter(theme => finish.includes(theme.finish)),
      theme => theme === currentTheme(), paint, theme => setTheme(theme.id, prefs)));
    themes.append(group);
  }
  const mode = choose([['', 'Light'], ['dark', 'Dark']], isDark() ? 'dark' : '', value => {
    setMode(value === 'dark', prefs);
  });
  // Each layout as the three panes in their places, in the colours of the theme that is on.
  const layouts = drawn(LAYOUTS, layout => layout.id === (document.documentElement.dataset.layout || ''), (swatch, layout) => {
    swatch.classList.add('layout-swatch'); swatch.dataset.shape = layout.id || 'classic';
  }, layout => setLayout(layout.id, prefs));
  const density = choose(DENSITIES, document.documentElement.dataset.density || '', value => setDensity(value, prefs));

  // Each menu is set in the face it names, so the choice previews itself.
  const saved = await prefs.get();
  const moduleStrip = choose([['auto', 'Auto-hide'], ['always', 'Always show']], saved.moduleStrip === 'always' ? 'always' : 'auto', async value => {
    const next = await prefs.set({ moduleStrip: value });
    applyModuleStrip(next.moduleStrip);
  });
  const treeStyle = choose(TREE_STYLES, saved.treeStyle || '', value => setTreeStyle(value, prefs));
  const fonts = { ...saved.fonts };
  const stackOf = (slot) => SLOTS[slot].faces.find(([name]) => name === fonts[slot])?.[1] || '';
  const rows = Object.entries(SLOTS).map(([slot, { label, fallback, faces }]) => {
    const menu = choose([['', fallback], ...faces.map(([name]) => [name, name])], fonts[slot] || '', (value) => {
      if (value) fonts[slot] = value; else delete fonts[slot];
      applyFonts(fonts); prefs.set({ fonts });
      menu.style.fontFamily = stackOf(slot);
    });
    menu.style.fontFamily = stackOf(slot);
    return row(label, null, menu);
  });

  const logo = choose([['', 'Integra'], ['emblem', 'Hammer and sickle']], saved.logo === 'emblem' ? 'emblem' : '', (value) => {
    applyLogo(value); prefs.set({ logo: value });
  });
  const replies = choose([['plain', 'Plain text'], ['bubbles', 'Bubbles']], saved.replies === 'bubbles' ? 'bubbles' : 'plain', (value) => {
    applyReplies(value); prefs.set({ replies: value });
  });

  const page = document.createElement('div');
  page.append(section('Navigation', row('Module strip', null, moduleStrip)));
  page.append(section('Theme', row('Mode', null, mode), themes, row('Logo', null, logo), row('Assistant replies', null, replies)), section('Layout', layouts, row('Density', null, density), row('File tree', 'Item style in every sidebar layout', treeStyle)), section('Fonts', ...rows));
  const sync = () => {
    mode.value = isDark() ? 'dark' : '';
    for (const theme of THEMES) {
      const swatch = swatches.get(theme.id); paint(swatch, theme);
      swatch.parentElement.setAttribute('aria-pressed', String(theme === currentTheme()));
    }
    LAYOUTS.forEach((layout, n) => layouts.children[n].setAttribute('aria-pressed', String(layout.id === (document.documentElement.dataset.layout || ''))));
    density.value = document.documentElement.dataset.density || '';
    treeStyle.value = document.documentElement.dataset.treeStyle || '';
  };
  window.addEventListener('integra:look-changed', sync);
  page.cleanup = () => window.removeEventListener('integra:look-changed', sync);
  return page;
}
