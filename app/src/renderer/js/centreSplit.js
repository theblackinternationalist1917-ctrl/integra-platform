/*
 * A note opened while a centre view is showing opens beside it: the view on the left, the note on
 * the right, half each, a divider between them to drag. The assistant panel folds away to make the
 * room and comes back when the note closes. Closing the note (its ×, or ⌘W) gives the view the
 * whole width back. Shared by every centre view (centreViews.js); the view says whether it is open.
 */

import { el, motion } from './goalsKit.js';
import { formatCombo } from './keys.js';

export function centreSplit({ api, els, editor, tree, center, anchor, closeNote, isOpen, onSplit = () => {}, onUnsplit = () => {} }) {
  const divider = el('div', 'goals-divider');
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-orientation', 'vertical');
  anchor.after(divider);
  const closer = el('button', 'goals-split-close', '×');
  closer.type = 'button';
  closer.title = `Close the note — ${formatCombo('ctrl+w', api.platform)}`;
  closer.setAttribute('aria-label', 'Close the note');
  closer.addEventListener('click', () => closeNote());
  center.appendChild(closer);
  // In the note's top-right corner, just under the formatting bar (whose height varies).
  const editorHost = document.getElementById('editor-host');
  const placeCloser = () => { closer.style.top = `${editorHost.offsetTop + 10}px`; };
  new ResizeObserver(() => { if (split) placeCloser(); }).observe(editorHost);

  let split = false;
  let assistantWasOpen = false;

  function open() {
    if (split) return;
    split = true;
    // Half each, every time; and the assistant folds away so both halves have room.
    center.style.setProperty('--goals-split', '50%');
    assistantWasOpen = els.panelRight.dataset.open === 'true';
    if (assistantWasOpen) els.panelRight.dataset.open = 'false';
    center.classList.add('is-split');
    onSplit();
    for (const part of [document.getElementById('toolbar-host'), document.getElementById('editor-host')]) {
      motion(part, [{ opacity: 0, transform: 'translateX(24px)' }, { opacity: 1, transform: 'none' }], { duration: 300 });
    }
    requestAnimationFrame(() => { editor.view?.requestMeasure(); placeCloser(); });
  }

  function close({ animate = true } = {}) {
    if (!split) return;
    split = false;
    center.classList.remove('is-split');
    if (assistantWasOpen) { els.panelRight.dataset.open = 'true'; assistantWasOpen = false; }
    onUnsplit({ animate });
    requestAnimationFrame(() => editor.view?.requestMeasure());
  }

  // A note or file opened while the view is showing opens beside it.
  for (const name of ['onOpen', 'onOpenFile']) {
    const original = tree[name];
    tree[name] = async (path, ...rest) => {
      const startedBesideView = isOpen();
      const result = await original(path, ...rest); // a PDF's page travels on, too
      if (startedBesideView && isOpen()) open();
      return result;
    };
  }
  // The note closed (⌘W, the ×, trashed): the view has the width again.
  new MutationObserver(() => { if (split && !els.emptyState.hidden) close(); })
    .observe(els.emptyState, { attributes: true, attributeFilter: ['hidden'] });

  divider.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    divider.setPointerCapture(e.pointerId);
    document.body.dataset.resizing = 'true';
    const box = center.getBoundingClientRect();
    const move = (ev) => {
      const share = Math.min(75, Math.max(25, ((ev.clientX - box.left) / box.width) * 100));
      center.style.setProperty('--goals-split', `${share.toFixed(1)}%`);
    };
    const up = () => {
      divider.removeEventListener('pointermove', move);
      delete document.body.dataset.resizing;
      editor.view?.requestMeasure();
    };
    divider.addEventListener('pointermove', move);
    divider.addEventListener('pointerup', up, { once: true });
  });
  divider.addEventListener('dblclick', () => center.style.setProperty('--goals-split', '50%'));

  return { open, close, get active() { return split; } };
}
