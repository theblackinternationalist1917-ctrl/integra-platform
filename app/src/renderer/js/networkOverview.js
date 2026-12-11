import { bookFrame } from './networkCoverFrame.js';
import { el, button } from './networkElements.js';
import { renderMarkdown } from './chatMarkdown.js';

export function overviewCover({ state, api, open, reload, notify }) {
  const section = el('section', 'net-overview-cover'), link = button('', open, 'net-overview-link');
  const frame = el('span', 'net-overview-frame');
  if (state.profile.cover) { const image = el('img'); image.src = state.profile.cover; image.alt = ''; frame.append(image); }
  else { const paper = el('span', 'net-overview-default'), logo = el('span', 'logo logo-hero'); paper.append(bookFrame(), logo);
    frame.append(paper); }
  link.setAttribute('aria-label', 'Read the full overview');
  link.append(frame, el('span', 'net-overview-network', state.profile.name), el('strong', 'net-overview-title', 'Overview'));
  section.append(link);
  if (state.canManage && api.cover) {
    const actions = el('div', 'net-overview-cover-actions');
    const change = reset => async () => { try { await api.cover(state.id, { revision: state.profile.revision, reset }); await reload(); } catch (e) { notify(e.message); } };
    actions.append(button('Change cover', change(false), 'net-ghost'));
    if (state.profile.cover) actions.append(button('Reset cover', change(true), 'net-ghost'));
    section.append(actions);
  }
  return section;
}
export function overviewPage(host, state, edit, back) {
  const article = el('article', 'net-overview-reader'), head = el('header', 'net-overview-reader-head');
  head.append(button('‹ Home', back, 'net-ghost'), el('h1', 'net-page-title', 'Overview'));
  if (state.canManage) head.append(button('Edit overview', edit, 'net-ghost'));
  const prose = el('div', 'net-mission-prose'); renderMarkdown(prose, state.profile.about || 'No overview yet.');
  article.append(head, prose); host.append(article);
}
