export const LAYOUT_OPTIONS = {
  align: ['Alignment', [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']]],
  size: ['Size', [['small', 'Small'], ['normal', 'Normal'], ['large', 'Large']]],
};

export function cleanLayout(saved, scope = 'text') {
  const defaults = { wrap: 'fill', align: scope === 'title' ? 'center' : 'left', size: 'normal' };
  return { wrap: 'fill', ...Object.fromEntries(Object.entries(LAYOUT_OPTIONS).map(([key, [, choices]]) => [key,
    choices.some(([value]) => value === saved?.[key]) ? saved[key] : defaults[key],
  ])) };
}

export function applyLayout(format, scope) {
  for (const [key, value] of Object.entries(format)) {
    document.documentElement.dataset[`${scope}${key[0].toUpperCase()}${key.slice(1)}`] = value;
  }
  try { localStorage.setItem(`integra:${scope}Format`, JSON.stringify(format)); } catch { /* session only */ }
  window.dispatchEvent(new Event('integra:title-layout'));
}

export function restoreLayouts() {
  for (const scope of ['text', 'title']) {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(`integra:${scope}Format`) || 'null'); } catch { /* defaults */ }
    applyLayout(cleanLayout(saved, scope), scope);
  }
}
