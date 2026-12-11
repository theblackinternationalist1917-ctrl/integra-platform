/*
 * Shared context menu popover used across the explorer, file tree, office bars, and views.
 */

import { el } from './dom.js';
import { toggleGuard } from './toggleMenu.js';
import { calm } from './reveal.js';

const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';

let openMenu = null;
const toggle = toggleGuard();

function closeMenu() {
  openMenu?.remove();
  openMenu = null;
}

/** Close the menu if one is open; true if it was. Escape's first job. */
export function dismissMenu() {
  const was = Boolean(openMenu);
  closeMenu();
  return was;
}

/** A menu at (x, y): `[{ label, key, run, danger, disabled, checked, style } | '-']`. */
export function menu(x, y, entries) {
  if (toggle.blocks()) return; // the press on its own button just closed it
  closeMenu();
  const box = el('div', 'ex-menu');
  box.setAttribute('role', 'menu');
  for (const entry of entries) {
    if (entry === '-') { box.append(el('div', 'ex-menu-sep')); continue; }
    const item = el('button', `ex-menu-item${entry.danger ? ' is-danger' : ''}${entry.checked ? ' is-checked' : ''}`);
    item.type = 'button';
    item.disabled = Boolean(entry.disabled);
    const label = el('span', null, entry.label);
    // An item may show itself as what it chooses: a font in its face, a style at its size (officeBar.js).
    if (entry.style) Object.assign(label.style, entry.style);
    item.append(label, el('kbd', null, entry.key || ''));
    item.addEventListener('click', () => { closeMenu(); entry.run(); });
    box.append(item);
  }
  document.body.append(box);
  const { width, height } = box.getBoundingClientRect();
  box.style.left = `${Math.max(8, Math.min(x, innerWidth - width - 8))}px`;
  box.style.top = `${Math.max(8, Math.min(y, innerHeight - height - 8))}px`;
  if (!calm()) box.animate([{ opacity: 0, transform: 'scale(0.96) translateY(-4px)' }, { opacity: 1, transform: 'none' }], { duration: 140, easing: EASE });
  openMenu = box;
  box.querySelector('button:not(:disabled)')?.focus();
}

if (typeof addEventListener === 'function') {
  addEventListener('mousedown', (e) => { if (openMenu && !openMenu.contains(e.target)) { toggle.dismissing(e); closeMenu(); } }, true);
  addEventListener('keydown', (e) => { if (openMenu && e.key === 'Escape') { e.stopPropagation(); closeMenu(); } }, true);
  addEventListener('blur', closeMenu);
}
