export function desktopEdition(selection) {
  const modules = new Set(selection.map(module => module.id));
  return { has: id => modules.has(id), entries: selection.flatMap(module => module.entries) };
}

export async function loadDesktopModules(edition) {
  const modules = await Promise.all(edition.entries.map(file => import('./' + file)));
  return Object.assign({}, ...modules);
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
