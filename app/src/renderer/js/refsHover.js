/*
 * A card for any reference at rest under the pointer (plan 07, section 5.3): title, where it lives
 * and the whole excerpt, the way the row would show it with room. Rows already hold their answer;
 * a plain integra:// link asks main once. A reference that cannot be shown gets no card.
 */
import { el } from './explorerItems.js';

const DELAY = 450;
let card = null, timer = 0, bound = false;

const hide = () => { clearTimeout(timer); card?.remove(); card = null; };

async function seenFor(target, api) {
  if (target.seen) return target.seen;
  const [seen] = await api.refs.resolve([target.getAttribute('href')]);
  return seen;
}

function show(target, seen) {
  if (!seen || seen.access !== 'ok' || !target.isConnected) return;
  hide();
  const when = seen.card?.due ? new Date(seen.card.due).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '';
  card = el('div', 'ref-hover');
  card.append(el('div', 'ref-hover-title', seen.title), el('div', 'ref-hover-where', seen.where || ''));
  const text = [seen.excerpt, when && !String(seen.excerpt).includes(when) ? `Due ${when}` : ''].filter(Boolean).join(' · ');
  if (text) card.append(el('div', 'ref-hover-text', text));
  document.body.append(card);
  const r = target.getBoundingClientRect(), c = card.getBoundingClientRect();
  card.style.left = `${Math.max(8, Math.min(r.left, innerWidth - c.width - 8))}px`;
  card.style.top = `${r.top - c.height - 6 >= 8 ? r.top - c.height - 6 : Math.min(r.bottom + 6, innerHeight - c.height - 8)}px`;
}

/** One pair of listeners for every row and link on the page. */
export function hoverRefs(api) {
  if (bound) return;
  bound = true;
  document.addEventListener('pointerover', (e) => {
    const target = e.target.closest?.('.ref-row, a[data-ref]');
    if (!target || target === card?.owner) return;
    hide();
    timer = setTimeout(async () => { try { show(target, await seenFor(target, api)); card && (card.owner = target); } catch { /* no card */ } }, DELAY);
  });
  document.addEventListener('pointerout', (e) => { if (e.target.closest?.('.ref-row, a[data-ref]')) hide(); });
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('scroll', hide, true);
}
