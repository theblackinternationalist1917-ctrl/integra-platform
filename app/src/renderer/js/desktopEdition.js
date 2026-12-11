const selections = {
  full: ['productivity', 'community', 'atlas', 'browser', 'news'],
  productivity: ['productivity'],
  community: ['community'],
};

export function desktopEdition(name) {
  const modules = new Set(Object.hasOwn(selections, name) ? selections[name] : selections.full);
  return { has: id => modules.has(id) };
}

export async function loadDesktopModules(edition) {
  const modules = await Promise.all([
    edition.has('productivity') && import('./goalsSetup.js'),
    edition.has('community') && import('./networkSetup.js'),
    edition.has('community') && import('./communitySetup.js'),
    edition.has('atlas') && import('./atlasSetup.js'),
    edition.has('browser') && import('./browserView.js'),
    edition.has('news') && import('./newsSetup.js'),
  ]);
  return Object.assign({}, ...modules.filter(Boolean));
}

export function hideUnavailableModules(edition) {
  const buttons = {
    productivity: ['toggle-goals', 'toggle-curriculum'],
    atlas: ['toggle-atlas'],
    browser: ['toggle-browser'],
    news: ['toggle-news'],
  };
  for (const [module, ids] of Object.entries(buttons)) {
    if (edition.has(module)) continue;
    for (const id of ids) document.getElementById(id).hidden = true;
  }
}
