/*
 * The looks of the app: its themes, its layouts and its density — what they are called, and the
 * one way each is put on. Settings → Appearance draws these lists; the theme key flips the mode.
 *
 * A theme is a family of colours, and every family has a light and a dark mode. The mode is
 * `data-palette` — a paper page, or a dark one — which the stylesheets already branch on; the
 * family is `data-theme`, a set of token values in themes.css. Classic is the absence of
 * `data-theme`, so the app as it always was needs neither attribute.
 */
const look = (chrome, side, surface, ink) => ({ chrome, side, surface, ink });
const ORIGINAL_THEMES = [
  { id: '', name: 'Classic', light: look('#0b0b0c', '#121215', '#dedede', '#a5a5a1'), dark: look('#0b0b0c', '#121215', '#0b0b0c', '#4a4a4f') },
  { id: 'graphite', name: 'Graphite', light: look('#111214', '#2c2d32', '#dedede', '#a5a5a1'), dark: look('#111214', '#2c2d32', '#0b0b0c', '#4a4a4f') },
  { id: 'parchment', name: 'Parchment', light: look('#110f0b', '#1a1711', '#e5dbc3', '#a8997a'), dark: look('#110f0b', '#1a1711', '#14110c', '#5c513d') },
  { id: 'daylight', name: 'Daylight', light: look('#c9c9c9', '#dadada', '#dedede', '#9a9a96'), dark: look('#262628', '#353537', '#323234', '#77777b') },
  { id: 'oxblood', name: 'Oxblood', light: look('#050506', '#1f0a0f', '#dedede', '#a5a5a1'), dark: look('#050506', '#1f0a0f', '#0b0b0c', '#4a4a4f') },
];
/** Material variants retain their original palette and both reading modes. */
export const THEMES = [
  ...ORIGINAL_THEMES,
  ...ORIGINAL_THEMES.map(theme => ({ ...theme,
    id: `${theme.id || 'classic'}-metallic`, name: `${theme.name} alloy`, finish: 'metallic',
  })),
  { id: 'lysios', name: 'Garnet', finish: 'lacquer',
    light: look('#16060b', '#350d18', '#eee5df', '#b5a09a'),
    dark: look('#16060b', '#350d18', '#17090e', '#685058') },
  { id: 'circuit', name: 'Circuit', finish: 'circuit',
    light: look('#071317', '#10272b', '#e1eeea', '#8ca9a0'),
    dark: look('#071317', '#10272b', '#0b1c20', '#456b65') },
  { id: 'circuit-noir', name: 'Circuit noir', finish: 'circuit',
    light: look('#050506', '#101013', '#f4f3f1', '#aaa4a7'),
    dark: look('#050506', '#101013', '#0c0b0e', '#65575e') },
];
/** Where the three panes sit. Classic is the absence of the attribute. */
export const LAYOUTS = [
  { id: '', name: 'Classic' },
  { id: 'mirrored', name: 'Mirrored' },
  { id: 'floating', name: 'Floating panels' },
  { id: 'studio', name: 'Studio' },
];
export const TREE_STYLES = [['', 'List'], ['compact', 'Compact'], ['cards', 'Cards'], ['panels', 'Panels'], ['circuit', 'Circuit']];
export const DENSITIES = [['compact', 'Compact'], ['', 'Comfortable'], ['spacious', 'Spacious']];

const known = (list, id) => list.some(item => (item.id ?? item[0]) === id) ? id : '';
/** The theme a set of preferences names; a name this build does not have is Classic. */
export const themeOf = (prefs = {}) => THEMES.find(t => t.id === prefs.theme) || THEMES[0];
export const currentTheme = () => THEMES.find(t => t.id === (document.documentElement.dataset.theme || '')) || THEMES[0];
export const isDark = () => document.documentElement.dataset.palette === 'dark';

function attribute(name, value) { if (value) document.documentElement.setAttribute(name, value); else document.documentElement.removeAttribute(name); }
/** Cached for boot.js, which paints before any stylesheet or preference has arrived. */
function remember(key, value) { try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch { /* this session only */ } }
function relayout() { window.dispatchEvent(new Event('integra:title-layout')); window.dispatchEvent(new Event('integra:look-changed')); }

function putTheme(theme, dark) {
  attribute('data-palette', dark ? 'dark' : ''); attribute('data-theme', theme.id);
  remember('integra:palette', dark ? 'dark' : ''); remember('integra:theme', theme.id);
  document.documentElement.style.removeProperty('background');
  remember('integra:bg', getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
  window.dispatchEvent(new Event('integra:look-changed'));
}
const layoutOf = id => id === 'stacked' ? 'studio' : known(LAYOUTS, id);
function putLayout(id) { const layout = layoutOf(id); attribute('data-layout', layout); remember('integra:layout', layout); relayout(); }
function putDensity(id) { attribute('data-density', known(DENSITIES, id)); remember('integra:density', known(DENSITIES, id)); relayout(); }

function putTreeStyle(id) { const style = known(TREE_STYLES, id); attribute('data-tree-style', style); remember('integra:tree-style', style); relayout(); }
export function setTreeStyle(id, prefs) { putTreeStyle(id); return prefs.set({ treeStyle: known(TREE_STYLES, id) }); }

/** At launch: put on what was saved. A name this build does not have falls back to the default. */
export function applyLook(prefs = {}) {
  putTheme(themeOf(prefs), prefs.palette === 'dark'); putLayout(prefs.layout); putDensity(prefs.density); putTreeStyle(prefs.treeStyle);
}
export function setTheme(id, prefs) { const theme = THEMES.find(t => t.id === id) || THEMES[0]; putTheme(theme, isDark()); return prefs.set({ theme: theme.id }); }
export function setMode(dark, prefs) { putTheme(currentTheme(), dark); return prefs.set({ palette: dark ? 'dark' : null }); }
export function setLayout(id, prefs) { putLayout(id); return prefs.set({ layout: layoutOf(id) }); }
export function setDensity(id, prefs) { putDensity(id); return prefs.set({ density: known(DENSITIES, id) }); }
/** The theme key: the same theme in its other mode, and say which. */
export function toggleMode({ prefs, onStatus }) {
  setMode(!isDark(), prefs);
  onStatus(`${currentTheme().name} · ${isDark() ? 'Dark' : 'Light'}`);
}
