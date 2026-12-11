/*
 * The expanded assistant: the conversation takes the wide column and the note moves to the
 * right, the way an AI app lays out — replies filling the page, the prompt at its foot.
 * Toggled from the button at the left of the Assistant header (or ⇧V), and remembered.
 *
 * Only the layout changes. The chat, the composer and every appearance setting (plain text or
 * bubbles, fonts, theme) are the same elements the side panel uses, so nothing is rebuilt and
 * a reply mid-stream keeps streaming across the switch.
 *
 * The switch is animated as two columns trading places, as a view transition (assistantWide.css):
 * the new layout is applied at once, and each column glides from its old box to its new one as a
 * picture of itself, its old look giving way to its new, the assistant passing over the note on
 * the way. Nothing inside is laid out again while it moves — the note and the panel's page are
 * laid out once, at their new widths — so the glide runs on the compositor at the display's rate.
 */

import { calm } from './reveal.js';
import { panelWidthLimit } from './resizers.js';
const KEY = 'integra:assistantWide';
const WIDTH = 'integra:assistantWideCenter';

export function assistantView({ row, assistant, editorColumn, toggle, onChange }) {
  let wide = false;
  let target = false; // what was last asked for: a swap under way lands on it, however it was started
  let swapping = null; // the view transition under way, if any

  const draw = (layoutChanged = true) => {
    row.classList.toggle('is-assistant-wide', wide);
    if (layoutChanged) row.dispatchEvent(new CustomEvent('assistant-layout', { detail: { wide } }));
    toggle.setAttribute('aria-pressed', String(wide));
    const expandLabel = assistant.dataset.page === 'community' ? 'Expand Community' : 'Expand the assistant';
    toggle.setAttribute('aria-label', wide ? 'Back to the side panel' : expandLabel);
    // The key after the dash belongs to keyHints.js, which follows rebinding; only the words change.
    const key = toggle.title.split(' — ')[1];
    toggle.title = `${wide ? 'Back to the side panel' : expandLabel}${key ? ` — ${key}` : ''}`;
    toggle.classList.toggle('is-on', wide);
  };

  function set(next, { animate = true } = {}) {
    if (next === target) return;
    target = next;
    swapping?.skipTransition();
    // A collapsed assistant cannot be expanded; opening it is part of the request.
    if (next) assistant.dataset.open = 'true';
    const swap = () => { wide = target; draw(); };
    const readingPdf = editorColumn.querySelector('.media-viewer:not([hidden]) .pdf-scroll');
    if (!animate || readingPdf || calm() || !document.startViewTransition) {
      swap();
      onChange?.(wide);
    } else {
      // The columns are named for the transition only while it runs (assistantWide.css `.is-swapping`).
      row.classList.add('is-swapping');
      const transition = swapping = document.startViewTransition(swap);
      transition.finished.finally(() => {
        if (swapping !== transition) return; // a newer swap took over; it clears up after itself
        swapping = null;
        row.classList.remove('is-swapping');
        onChange?.(wide);
      });
    }
    try { localStorage.setItem(KEY, next ? '1' : '0'); } catch { /* this session only */ }
  }

  toggle.addEventListener('click', () => set(!target));

  // Expanded, the divider sizes the column on its right (the note, or Goals): dragged left, that
  // column widens. Handled here, ahead of the side panel's own drag, and remembered.
  const handle = row.querySelector('#resize-right');
  try { const w = localStorage.getItem(WIDTH); if (w) row.style.setProperty('--wide-center', w); } catch { /* default */ }
  handle.addEventListener('mousedown', (event) => {
    if (!wide) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    handle.dataset.dragging = 'true';
    document.body.dataset.resizing = 'true';
    const startX = event.clientX;
    const startWidth = editorColumn.getBoundingClientRect().width;
    const most = panelWidthLimit(editorColumn, assistant, 200);
    // The floor is the right panel's own (app.js's `min: 220`): the two trade places, and a column
    // that cannot be squeezed as far as the panel it swaps with is the odd one out. It was 320 —
    // above this column's own default width (the panel's 234, when no drag has been remembered) —
    // so the first move of a *narrowing* drag yanked the note up to 320 and it stuck there.
    const onMove = (move) => {
      const width = Math.min(most, Math.max(220, startWidth + (move.clientX - startX) * (document.documentElement.dataset.layout === 'mirrored' ? 1 : -1)));
      row.style.setProperty('--wide-center', `${Math.round(width)}px`);
    };
    const onUp = () => {
      handle.dataset.dragging = 'false';
      document.body.dataset.resizing = 'false';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      try { localStorage.setItem(WIDTH, row.style.getPropertyValue('--wide-center')); } catch { /* this session only */ }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, true);
  // Collapsing the assistant (⇧E) while it is expanded puts the note back in the middle.
  new MutationObserver(() => { if (target && assistant.dataset.open === 'false') set(false, { animate: false }); else draw(false); })
    .observe(assistant, { attributes: true, attributeFilter: ['data-open', 'data-page'] });

  draw();
  try { if (localStorage.getItem(KEY) === '1') set(true, { animate: false }); } catch { /* default layout */ }

  return {
    toggle: () => set(!target),
    // Shell entries (the Hub, the module strip) mean open, not flip: a workspace already wide stays wide.
    open: () => set(true),
    get wide() { return wide; },
  };
}
