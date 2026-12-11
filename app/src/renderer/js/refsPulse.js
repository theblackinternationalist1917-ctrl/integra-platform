/*
 * The short highlight on an item a reference just opened (plan 07, section 5.3). The view may take a
 * moment to draw it, so look for a little while; off when motion is reduced.
 */
import { calm } from './reveal.js';

export function pulse(id, { tries = 12, wait = 100 } = {}) {
  if (!id || calm() || !/^[A-Za-z0-9_-]{1,40}$/.test(id)) return;
  const find = () => document.querySelector(`.pb-card[data-id="${id}"]`);
  const attempt = (left) => {
    const node = find();
    if (!node) { if (left > 0) setTimeout(() => attempt(left - 1), wait); return; }
    node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    node.classList.remove('ref-pulse'); void node.offsetWidth; node.classList.add('ref-pulse');
    node.addEventListener('animationend', () => node.classList.remove('ref-pulse'), { once: true });
  };
  attempt(tries);
}
