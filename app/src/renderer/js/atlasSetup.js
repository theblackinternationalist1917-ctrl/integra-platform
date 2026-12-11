import { networkVariants } from './networkVariants.js';
/*
 * Atlas in the window (plan 02, plan 05): the red star at the centre of the title bar and Shift+A open it in the
 * centre, through the centre-view registry; atlas folders in the file tree and atlas links open it at that atlas.
 * It opens like zooming down onto a map — from slightly above, out of focus — and pulls back up when it closes.
 */
import { el } from './explorerItems.js';
import { centreViews } from './centreViews.js';
import { atlasView } from './atlasView.js';
import { atlasReview } from './atlasReview.js';
import { motion } from './goalsKit.js';

export function atlasSetup({ api, keymap, setStatus, tree }) {
  const center = document.querySelector('.center');
  const star = document.getElementById('toggle-atlas');
  const section = el('section', 'atlas-view'); section.hidden = true; section.setAttribute('aria-label', 'Atlas');
  center.append(section);
  const view = atlasView({ api, section, setStatus });
  const variants = networkVariants({ api, section, feature: 'atlas', onPersonal: () => view.show(), notify: setStatus });
  let isOpen = false, release = null, pending = null;

  function show() {
    isOpen = true; section.hidden = false; variants.refresh().catch(e => setStatus(e.message));
    star?.classList.add('is-on'); star?.setAttribute('aria-pressed', 'true');
    centreViews.sync();
    release = keymap.pushEscape(() => { if (!view.cancel()) close(); });
    const target = pending; pending = null;
    motion(section, [{ opacity: 0, transform: 'scale(1.045)', filter: 'blur(3px)' }, { opacity: 1, transform: 'none', filter: 'none' }], { duration: 360 });
    requestAnimationFrame(() => view.resize());
    if (!variants.active) return view.show(target?.path || null, target?.focus || null);
  }
  function close({ animate = true } = {}) {
    if (!isOpen) return;
    isOpen = false; view.hide();
    star?.classList.remove('is-on'); star?.setAttribute('aria-pressed', 'false');
    centreViews.sync();
    release?.(); release = null;
    const done = () => { if (!isOpen) section.hidden = true; };
    if (!animate) { done(); return; }
    motion(section, [{ opacity: 1, transform: 'none', filter: 'none' }, { opacity: 0, transform: 'scale(1.03)', filter: 'blur(2px)' }], { duration: 200 }).then(done);
  }
  centreViews.register({ id: 'atlas', button: star, label: 'Atlas', open: show, close, isOpen: () => isOpen, reveal: (path, focus) => openAt(path, focus) });
  window.addEventListener('integra:vault-opened', () => { close({ animate: false }); view.reset(); });
  window.addEventListener('resize', () => { if (isOpen) view.resize(); });

  /** Open the atlas folder `path`, optionally at `focus` (`feature=…`, `layer=…`, `view=…`). */
  async function openAt(path, focus = null) {
    if (variants.active) await variants.choose('');
    if (isOpen) { await view.show(path, focus); return; }
    pending = { path, focus };
    await centreViews.open('atlas');
  }
  if (tree) tree.onOpenAtlas = (path) => openAt(path);
  atlasReview({ api, host: section, onShow: () => { if (!isOpen) centreViews.open('atlas'); } });
  api.atlas.onOpened?.((target) => (typeof target === 'string' ? openAt(target) : openAt(target.path, target.anchor)));
  return { openAt, toggle: () => centreViews.toggle('atlas') };
}
