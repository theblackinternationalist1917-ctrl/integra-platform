/*
 * The assistant's atlas proposals (plan 02 §5.6): a review sheet over the Atlas view listing each proposed layer with
 * the counts Integra itself got by running the recipe or checking the extracted rows, what could not be placed, the
 * licence, and a few names. Nothing is written until Add; Decline (or closing) writes nothing.
 */
import { el } from './explorerItems.js';

export function atlasReview({ api, host, onShow }) {
  api.atlas.onReview?.((review) => {
    onShow?.();
    host.querySelector('.atlas-review')?.remove();
    const box = el('section', 'atlas-review'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Proposed atlas layers');
    const title = review.create ? `New atlas: ${review.create}` : `Add to ${String(review.atlas).split('/').pop().replace(/\.atlas$/i, '')}`;
    box.append(el('h3', 'atlas-review-title', title));
    if (review.description) box.append(el('p', 'atlas-review-desc', review.description));
    const list = el('div', 'atlas-review-layers');
    for (const l of review.layers) {
      const row = el('div', `atlas-review-layer${l.error ? ' is-error' : ''}`);
      row.append(el('div', 'atlas-review-name', l.name));
      if (l.error) row.append(el('div', 'atlas-review-meta', l.error));
      else {
        const meta = [`${l.count} on the map`, l.unplaced ? `${l.unplaced} not placed` : '', l.extracted ? 'checked against quotes' : '',
          l.licence && l.licence !== 'unknown' ? `licence ${l.licence}` : 'licence unknown'].filter(Boolean).join(' · ');
        row.append(el('div', 'atlas-review-meta', meta));
        if (l.sample.length) row.append(el('div', 'atlas-review-sample', l.sample.join(', ')));
        if (l.url) row.append(el('div', 'atlas-review-url', l.url));
      }
      list.append(row);
    }
    const actions = el('div', 'atlas-review-actions');
    const no = el('button', null, 'Decline'); no.type = 'button';
    const yes = el('button', 'atlas-review-add', 'Add'); yes.type = 'button';
    yes.disabled = !review.layers.some((l) => !l.error && l.count > 0);
    actions.append(no, yes);
    box.append(list, actions);
    host.append(box);
    const decide = (accept) => { api.atlas.decide({ id: review.id, accept }); box.remove(); };
    no.addEventListener('click', () => decide(false));
    yes.addEventListener('click', () => decide(true));
    yes.focus();
  });
}
