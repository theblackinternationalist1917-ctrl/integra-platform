import { registerBookmarkOpener } from './bookmarks.js';
import { networkVariants } from './networkVariants.js';
/*
 * News in the window (plan 01, plan 05): the folded newspaper to the right of the star, and Shift+H, open it
 * in the centre through the centre-view registry. The cache refreshes in the background; while the view is
 * open a `news:changed` nudge re-reads it, so a check that landed new items shows them without a manual reload.
 * News is in the 'reading' group with the browser pane: an article opens beside the river, not in its place.
 * It comes in like a page laid on the desk — rising a little as it settles — and lifts away the same way.
 */
import { el } from './explorerItems.js';
import { centreViews } from './centreViews.js';
import { newsView } from './newsView.js';
import { motion } from './goalsKit.js';

export function newsSetup({ api, keymap, setStatus }) {
  const center = document.querySelector('.center');
  const button = document.getElementById('toggle-news');
  const section = el('section', 'news'); section.hidden = true; section.setAttribute('aria-label', 'News');
  center.append(section);
  const view = newsView({ api, section, setStatus });
  const variants = networkVariants({ api, section, feature: 'news', onPersonal: () => view.show(), notify: setStatus });
  let isOpen = false, release = null;

  function show() {
    isOpen = true; section.hidden = false; variants.refresh().catch(e => setStatus(e.message));
    button?.classList.add('is-on'); button?.setAttribute('aria-pressed', 'true');
    centreViews.sync();
    release = keymap.pushEscape(close);
    motion(section, [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: 300 });
    return view.show();
  }
  function close({ animate = true } = {}) {
    if (!isOpen) return;
    isOpen = false; view.hide();
    button?.classList.remove('is-on'); button?.setAttribute('aria-pressed', 'false');
    centreViews.sync();
    release?.(); release = null;
    const done = () => { if (!isOpen) section.hidden = true; };
    if (!animate) { done(); return; }
    motion(section, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(8px)' }], { duration: 180 }).then(done);
  }
  centreViews.register({ id: 'news', group: 'reading', button, label: 'News', open: show, close, isOpen: () => isOpen });
  registerBookmarkOpener('news', async path => { await centreViews.open('news'); await view.show(path); });
  window.addEventListener('integra:vault-opened', () => { close({ animate: false }); view.reset(); });
  api.news.onChanged(() => { if (isOpen) view.refresh(); });
  // A hand edit to a set note (it is a note) is picked up like any other vault change.
  api.vault.onChanged(() => { if (isOpen) view.refresh(); });
  return { toggle: () => centreViews.toggle('news') };
}
