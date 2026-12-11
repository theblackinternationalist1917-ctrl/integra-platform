/* Community chat lives in the right panel. Expanding that panel reveals the full Community layout;
 * the same view owns the conversation and draft at both sizes. */
import { el } from './explorerItems.js';
import { communityView } from './communityView.js';
import { ringBanner } from './chatRing.js';
import { unreadChats } from './chatGroups.js';

export function communitySetup({ api, collab, pages, setStatus }) {
  const panel = document.getElementById('panel-right');
  const button = document.getElementById('toggle-community');
  const section = el('section', 'community'); section.hidden = true; section.setAttribute('aria-label', 'Community');
  const view = communityView({ api, collab, section, setStatus });
  pages.register('community', { title: 'Community', button, make: () => {
    section.hidden = false;
    return { el: section, refresh: () => view.show().then(dot).catch(error => setStatus(error.message)), destroy: () => { section.hidden = true; view.hide(); } };
  } });
  const isOpen = () => pages.page === 'community';
  const show = () => { panel.dataset.open = 'true'; if (!isOpen()) pages.show('community'); };
  async function dot() {
    const chat = collab.shared ? await api.collab.chat().catch(() => null) : null;
    button.classList.toggle('has-unread', !isOpen() && Boolean(chat) && unreadChats(chat).size > 0);
  }
  api.collab.onChat(dot);
  panel.addEventListener('assistant-page', () => { queueMicrotask(dot); });
  let root = collab.state?.root || null;
  window.addEventListener('integra:vault-opened', (event) => {
    const next = event.detail;
    // The first open notification can arrive after someone has already opened chat during a join.
    if (!root || root === next) { root = next; return; }
    root = next;
    if (isOpen()) pages.close(); view.reset(); dot();
  });
  ringBanner({ api, onJoin: (ring) => { show(); view.open(ring.channel); } });
  window.addEventListener('integra:group-discussion', (event) => {
    if (typeof event.detail !== 'string') return;
    show(); view.open(event.detail);
  });
  return { toggle() { if (isOpen()) pages.close(); else show(); } };
}
