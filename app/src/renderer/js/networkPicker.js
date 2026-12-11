import { el, button } from './networkElements.js';
import { bookFrame } from './networkCoverFrame.js';

/** Membership is chosen here, apart from the pages inside a selected network. */
export function networkPicker({ networks, select, create, join, openCommons = null, none = !networks.length }) {
  const page = el('section', 'net-picker'), head = el('header', 'net-picker-head'), copy = el('div');
  copy.append(el('span', 'net-picker-eyebrow', 'Your networks'), el('h1', 'net-page-title', none ? 'No networks yet' : 'Networks'));
  const actions = el('div', 'net-actions');
  if (openCommons) actions.append(button('Public Commons', openCommons, 'net-ghost'));
  if (create) actions.append(button('Create network', create, 'net-ghost'));
  actions.append(button('Join with an invite', join, 'net-ghost')); head.append(copy, actions); page.append(head);
  const byId = new Map(networks.map(n => [n.id, n]));
  const grid = el('div', 'net-picker-grid');
  for (const network of networks) {
    const card = button('', () => select(network.id), 'net-picker-card'); card.dataset.network = network.id;
    const frame = el('span', 'net-picker-cover'), paper = el('span', 'net-overview-default');
    const logo = el('span', 'logo logo-hero'); paper.append(bookFrame(), logo); frame.append(paper); frame.setAttribute('aria-hidden', 'true');
    const parent = network.parentGlobalId ? byId.get(network.parentGlobalId) : null;
    const kindLabel = network.collection ? 'Collection' : parent ? `Subnet · ${parent.name}` : 'Network';
    card.append(frame, el('span', 'net-picker-eyebrow', kindLabel), el('strong', null, network.name));
    if (network.about) card.append(el('span', 'net-picker-about', network.about.replace(/^\s*#+\s*/gm, '').replace(/[#*_`>\[\]]/g, '').replace(/\s+/g, ' ').trim()));
    card.append(el('span', 'net-picker-enter', network.paused ? 'Connection paused · Open →' : 'Open network →'));
    grid.append(card);
  }
  page.append(grid); return page;
}
