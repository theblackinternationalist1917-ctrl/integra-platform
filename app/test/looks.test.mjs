import test from 'node:test';
import assert from 'node:assert/strict';
import { THEMES, LAYOUTS, DENSITIES, themeOf, applyLook, setTheme, setMode, setLayout, setDensity } from '../src/renderer/js/looks.js';

test('a saved look resolves to a theme this build has', () => {
  assert.equal(themeOf({}).name, 'Classic');
  assert.equal(themeOf({ palette: 'dark' }).name, 'Classic', 'the mode alone is Classic in its dark mode');
  assert.equal(themeOf({ palette: 'dark', theme: 'oxblood' }).id, 'oxblood');
  assert.equal(themeOf({ theme: 'removed-theme' }).id, '', 'an unknown name falls back to Classic');
});

test('every theme has a light and a dark mode it can draw in miniature', () => {
  assert.equal(new Set(THEMES.map(t => t.id)).size, THEMES.length);
  for (const theme of THEMES) for (const mode of ['light', 'dark'])
    for (const key of ['chrome', 'side', 'surface', 'ink']) assert.match(theme[mode][key], /^#[0-9a-f]{6}$/, `${theme.name} ${mode} ${key}`);
  assert.deepEqual(LAYOUTS.map(l => l.id), ['', 'mirrored', 'floating', 'studio']);
  assert.deepEqual(DENSITIES.map(d => d[0]), ['compact', '', 'spacious']);
});


test('theme and layout changes preserve mode and normalize cached and saved choices', async t => {
  const names = ['document', 'window', 'localStorage', 'getComputedStyle'];
  const before = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => { for (const [name, descriptor] of before) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name]; } });
  const properties = new Map([['background', '#old']]), cache = new Map(), dataset = {};
  const style = { setProperty: (k,v) => properties.set(k,v), removeProperty: k => properties.delete(k) };
  const attr = name => name.slice(5).replace(/-([a-z])/g, (_,letter) => letter.toUpperCase());
  const root = { dataset, style, setAttribute: (k,v) => { dataset[attr(k)] = v; }, removeAttribute: k => { delete dataset[attr(k)]; } };
  globalThis.document = { documentElement: root };
  globalThis.window = { dispatchEvent() {} };
  globalThis.localStorage = { setItem: (k,v) => cache.set(k,v), removeItem: k => cache.delete(k) };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '#050506' });
  const saved = {}, prefs = { set: async value => Object.assign(saved,value) };
  applyLook({ theme: 'graphite', palette: 'dark', layout: 'mirrored', density: 'compact' });
  assert.equal(dataset.theme, 'graphite'); assert.equal(dataset.palette, 'dark');
  assert.equal(dataset.layout, 'mirrored');
  assert.ok(!properties.has('background'), 'the prepaint background does not override a newly selected theme');
  await setTheme('parchment', prefs); assert.equal(dataset.palette, 'dark');
  await setMode(false, prefs); assert.equal(dataset.theme, 'parchment'); assert.equal(dataset.palette, undefined);
  assert.equal(cache.get('integra:theme'), 'parchment'); assert.equal(cache.has('integra:palette'), false);
  await setLayout('removed', prefs); await setDensity('removed', prefs); await setTheme('removed', prefs);
  assert.equal(dataset.layout, undefined); assert.equal(dataset.density, undefined); assert.equal(dataset.theme, undefined);
  assert.deepEqual(saved, { theme: '', palette: null, layout: '', density: '' });
  await setLayout('stacked', prefs); assert.equal(dataset.layout, 'studio', 'retired Assistant below opens the replacement');
});
