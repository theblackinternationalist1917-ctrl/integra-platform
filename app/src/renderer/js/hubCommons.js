import { el, button } from './networkElements.js';
import { renderCommonsPage } from './networkCommons.js';

export function hubCommons({ section, kernelApi, setStatus, onBack = () => {} }) {
  const overview = el('section', 'platform-commons-preview');
  const header = el('header', 'platform-commons-header');
  const list = el('div', 'platform-commons-items');
  list.setAttribute('aria-live', 'polite');
  const host = el('div', 'platform-commons-catalog');
  host.hidden = true;
  const browse = button('Browse Commons', () => open(), 'platform-commons-browse');
  header.append(el('h2', null, 'Templates and packages'), browse);
  overview.append(header, list);
  section.append(overview, host);
  let catalog;
  let generation = 0;

  async function refresh() {
    const request = ++generation;
    try {
      const results = await kernelApi.commons.search({ limit: 3 });
      if (request !== generation) return;
      list.replaceChildren();
      for (const pkg of results) {
        const entry = el('article', 'platform-commons-entry');
        entry.append(button(pkg.title, () => open(pkg.manifestHash)));
        if (pkg.summary) entry.append(el('p', null, pkg.summary));
        list.append(entry);
      }
      if (!results.length) list.append(el('p', null, 'No packages in the local catalog yet.'));
    } catch {
      if (request === generation) list.replaceChildren(el('p', null, 'The Commons catalog is unavailable.'));
    }
  }

  function close() {
    generation++;
    catalog?.destroy();
    catalog = null;
    host.replaceChildren();
    host.hidden = true;
    for (const child of section.children) if (child !== host) child.hidden = false;
  }

  function open(selectedHash = null) {
    generation++;
    for (const child of section.children) child.hidden = child !== host;
    catalog = renderCommonsPage({
      host, kernelApi, selectedHash, notify: setStatus,
      back: () => { close(); refresh(); onBack(); browse.focus(); },
    });
    section.scrollTop = 0;
    host.querySelector('button')?.focus();
  }
  return { close, refresh };
}
