import { el, icon } from './explorerItems.js';
import { bookmarkButton } from './bookmarks.js';

/** A decorative map symbol, deliberately independent of the atlas's contents. */
function mapIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  for (const d of ['M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z', 'M9 3v15M15 6v15']) {
    const path = document.createElementNS(svg.namespaceURI, 'path'); path.setAttribute('d', d); svg.append(path);
  }
  return svg;
}

export function atlasLibrary({ all, onCreate, onImport, onOpen }) {
  const library = el('div', 'atlas-library');
  const header = el('header', 'atlas-library-head');
  const heading = el('div', 'atlas-library-heading');
  const title = el('h1', 'atlas-list-head', 'Atlases');
  const count = el('span', 'atlas-library-count', String(all.length));
  count.setAttribute('aria-label', `${all.length} ${all.length === 1 ? 'atlas' : 'atlases'}`);
  title.append(count);
  heading.append(title, el('p', 'atlas-library-description', 'Maps in this vault.'));
  const actions = el('div', 'atlas-list-actions');
  const bring = el('button', 'atlas-new', 'Import'); bring.type = 'button'; bring.title = 'Import atlas';
  bring.prepend(icon('up')); bring.addEventListener('click', onImport);
  const make = el('button', 'atlas-new is-primary', 'New atlas'); make.type = 'button';
  make.prepend(icon('plus')); make.addEventListener('click', onCreate);
  actions.append(bring, make); header.append(heading, actions);
  const grid = el('div', 'atlas-library-grid'); grid.setAttribute('aria-label', 'Atlases');
  const rows = all.map(a => {
    const card = el('article', 'atlas-library-card');
    const open = el('button', 'atlas-list-item'); open.type = 'button'; open.title = `Open ${a.title}`;
    const glyph = el('span', 'atlas-library-symbol'); glyph.append(mapIcon());
    const details = el('span', 'atlas-library-details');
    const location = a.path.includes('/') ? a.path.slice(0, a.path.lastIndexOf('/')) : 'Vault';
    details.append(el('span', 'atlas-library-name', a.title), el('span', 'atlas-library-location', location));
    open.append(glyph, details, icon('forward', 'atlas-library-arrow'));
    open.addEventListener('click', () => onOpen(a.path));
    card.append(open, bookmarkButton(() => ({ path: a.path, title: a.title })));
    grid.append(card); return { card, a };
  });
  library.append(header);
  if (all.length > 5) {
    const search = el('input', 'atlas-library-search'); search.type = 'search';
    search.placeholder = 'Find an atlas'; search.setAttribute('aria-label', 'Find an atlas');
    const result = el('p', 'atlas-library-result'); result.setAttribute('role', 'status'); result.hidden = true;
    search.addEventListener('input', () => {
      const query = search.value.trim().toLocaleLowerCase();
      rows.forEach(({ card, a }) => { card.hidden = !`${a.title} ${a.path}`.toLocaleLowerCase().includes(query); });
      result.hidden = rows.some(({ card }) => !card.hidden); result.textContent = 'No matching atlases.';
    });
    library.append(search, result);
  }
  if (all.length) library.append(grid);
  else {
    const empty = el('div', 'atlas-library-empty'); empty.append(mapIcon(), el('h2', null, 'Your first atlas'),
      el('p', null, 'Create an atlas or import one to begin mapping.'));
    library.append(empty);
  }
  return library;
}
