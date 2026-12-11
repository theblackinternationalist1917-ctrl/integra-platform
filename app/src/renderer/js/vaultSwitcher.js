/* The footer's vault picker. Reuses the same IPC and leaving/opened events as Settings. */
import { exportVault, importPackage } from './vaultPackage.js';
import { originalsBanner } from './originalsBanner.js';
import { plainError } from './dom.js';
const FOLDER = 'M3.5 7v10.5A1.5 1.5 0 0 0 5 19h14a1.5 1.5 0 0 0 1.5-1.5v-8A1.5 1.5 0 0 0 19 8h-7.5L9.8 5.5H5A1.5 1.5 0 0 0 3.5 7z';
const nameOf = root => root.split(/[\\/]/).filter(Boolean).pop() || root;

function el(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}
function icon(path, className = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  if (className) svg.setAttribute('class', className);
  const stroke = document.createElementNS(svg.namespaceURI, 'path');
  stroke.setAttribute('d', path); svg.append(stroke);
  return svg;
}
function where(root) {
  const parts = root.replace(/\\/g, '/').replace(/^\/Users\/[^/]+/, '~').split('/').slice(0, -1);
  return parts.length <= 3 ? parts.join('/') || '/' : `…/${parts.slice(-2).join('/')}`;
}

export function vaultSwitcher({ button, name, api, setStatus }) {
  const folder = document.getElementById('vault-open-folder');
  const box = el('div', 'vault-menu'); box.id = 'vault-menu';
  box.setAttribute('popover', 'auto'); box.setAttribute('role', 'menu'); box.setAttribute('aria-label', 'Vaults');
  document.body.append(box);
  const originals = originalsBanner(button.closest('.sidebar-footer'));
  let current = null, busy = false, request = 0;
  api.packages?.onOpened?.(async (picked) => { const root = await importPackage(api, setStatus, { picked, current }); if (root) switchTo(root); });
  const shown = () => box.matches(':popover-open');
  const close = () => { if (shown()) box.hidePopover(); button.setAttribute('aria-expanded', 'false'); };
  const items = () => [...box.querySelectorAll('button:not(:disabled)')];

  function setCurrent(root) {
    current = root;
    name.textContent = root ? nameOf(root) : 'Open a vault';
    button.title = root ? `Switch vault — ${root}` : 'Open a vault';
    button.setAttribute('aria-label', root ? `Switch vault, ${nameOf(root)}` : 'Open a vault');
    close();
    if (root) originals.refresh();
  }
  function position() {
    const anchor = button.closest('.sidebar-footer').getBoundingClientRect();
    box.style.maxHeight = `${Math.max(80, anchor.top - 16)}px`;
    const { width, height } = box.getBoundingClientRect();
    box.style.left = `${Math.max(8, Math.min(anchor.left + 8, innerWidth - width - 8))}px`;
    box.style.top = `${Math.max(8, anchor.top - height - 8)}px`;
  }
  const status = (text, error = false) => {
    let note = box.querySelector('.vault-menu-status');
    if (!note) { note = el('div', 'vault-menu-status'); note.setAttribute('role', 'status'); box.append(note); }
    note.textContent = text; note.classList.toggle('is-error', error);
    if (shown()) position();
  };
  async function switchTo(root) {
    if (busy) return;
    if (root && root === current) { close(); button.focus(); return; }
    busy = true; button.disabled = folder.disabled = true;
    for (const item of items()) item.disabled = true;
    try {
      const wait = [];
      window.dispatchEvent(new CustomEvent('integra:vault-leaving', { detail: { wait } }));
      await Promise.all(wait);
      const opened = root ? await api.vault.open(root) : await api.vault.pick();
      if (opened) {
        setCurrent(opened);
        window.dispatchEvent(new CustomEvent('integra:vault-opened', { detail: opened }));
      }
      close();
    } catch (error) {
      const text = plainError(error);
      if (shown()) status(text, true); else setStatus(text);
    } finally {
      busy = false; button.disabled = folder.disabled = false;
      for (const item of box.querySelectorAll('button')) item.disabled = false;
      if (shown()) items()[0]?.focus(); else button.focus();
    }
  }
  function render(recent) {
    box.replaceChildren(el('div', 'vault-menu-heading', 'Vaults'));
    const roots = [...new Set([current, ...recent].filter(root => typeof root === 'string' && root))];
    for (const root of roots) {
      const item = el('button', 'vault-menu-item'); item.type = 'button'; item.title = root;
      item.setAttribute('role', 'menuitemradio'); item.setAttribute('aria-checked', String(root === current));
      item.tabIndex = -1;
      const copy = el('span', 'vault-menu-copy');
      copy.append(el('span', 'vault-menu-name', nameOf(root)), el('span', 'vault-menu-path', where(root)));
      item.append(icon(FOLDER), copy);
      if (root === current) item.append(icon('m5 12 4 4 10-10', 'vault-menu-check'));
      item.addEventListener('click', () => switchTo(root)); box.append(item);
    }
    if (roots.length) { const sep = el('div', 'vault-menu-separator'); sep.setAttribute('role', 'separator'); box.append(sep); }
    const other = el('button', 'vault-menu-item'); other.type = 'button'; other.tabIndex = -1;
    other.setAttribute('role', 'menuitem');
    other.append(icon(`${FOLDER} M12 11v5 M9.5 13.5h5`), el('span', '', 'Open as vault'));
    other.addEventListener('click', () => switchTo(null)); box.append(other);
    const PKG = 'M4 7.5 12 3.5l8 4v9l-8 4-8-4z M4 7.5l8 4 8-4 M12 11.5v9';
    const pkgItem = (label, run) => { const b = el('button', 'vault-menu-item'); b.type = 'button'; b.tabIndex = -1; b.setAttribute('role', 'menuitem'); b.append(icon(PKG), el('span', '', label)); b.addEventListener('click', () => { close(); run(); }); box.append(b); };
    pkgItem('Import vault…', async () => { const root = await importPackage(api, setStatus, { current }); if (root) switchTo(root); });
    if (current) pkgItem('Export vault…', () => exportVault(api, setStatus));
    for (const item of items()) item.disabled = busy;
  }
  async function open(last = false) {
    if (busy) return;
    const ticket = ++request;
    render([]); box.showPopover(); button.setAttribute('aria-expanded', 'true');
    position(); status('Loading vaults…');
    (last ? items().at(-1) : items()[0])?.focus();
    try {
      const { recent } = await api.vault.recent();
      if (ticket !== request || !shown()) return;
      const focused = document.activeElement?.title;
      render(recent || []); position();
      (items().find(item => item.title === focused) || (last ? items().at(-1) : items()[0]))?.focus();
    } catch (error) { if (ticket === request && shown()) status(plainError(error), true); }
  }
  button.addEventListener('click', () => shown() ? close() : open());
  folder.addEventListener('click', async () => {
    close();
    try { await api.vault.openFinder(); } catch (error) { setStatus(plainError(error)); }
  });
  button.addEventListener('keydown', event => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault(); if (!shown()) open(event.key === 'ArrowUp');
  });
  box.addEventListener('toggle', () => button.setAttribute('aria-expanded', String(shown())));
  box.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); close(); button.focus(); return; }
    if (event.key === 'Tab') { close(); button.focus(); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const choices = items(), index = choices.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1
      : (index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
    choices[next]?.focus();
  });
  window.addEventListener('resize', close);
  return { setCurrent };
}
