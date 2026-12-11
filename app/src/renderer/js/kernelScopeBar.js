/*
 * Native `+` Menu Integration for AI Read Scopes & Zero-Trust Live Studio (`kernelScopeBar.js`).
 *
 * Keeps the minimized side panel and expanded composer bar 100% uncluttered (zero extra links,
 * dots, or truncated labels) by tucking Live Studio and native `.switch` Read-Scope controls
 * cleanly inside Integra's existing `.plus-menu`.
 */
import { createKernelStudio } from './kernelStudio.js';

const SCOPES = [
  { key: 'vault', label: 'Vault files' },
  { key: 'inbox', label: 'Network inbox' },
  { key: 'plans', label: 'Plans & curricula' },
  { key: 'atlasNews', label: 'Atlas & news' },
  { key: 'sealed', label: 'Sealed areas', warn: true },
];

export function attachKernelPlusMenu(menu, { closeMenu, gicon } = {}) {
  const kernelApi = window.integra?.kernel;
  if (!kernelApi || !menu) return null;

  const studio = createKernelStudio(kernelApi);

  // Live Studio entry sits right beside Research in the + menu.
  const studioRow = document.createElement('button');
  studioRow.type = 'button';
  studioRow.className = 'plus-item';
  studioRow.setAttribute('role', 'menuitem');
  if (typeof gicon === 'function') studioRow.append(gicon('spark'));
  const studioName = document.createElement('span');
  studioName.className = 'plus-item-name';
  studioName.textContent = 'Live Studio';
  studioRow.append(studioName);
  studioRow.addEventListener('mousedown', (e) => e.preventDefault());
  studioRow.addEventListener('click', () => {
    closeMenu?.();
    studio.toggle();
  });
  menu.append(studioRow);

  // Quiet hairline divider + Read-Scope switches (stay open while toggling multiple scopes).
  const sep = document.createElement('div');
  sep.className = 'plus-section-label';
  sep.textContent = 'AI Read Scope';
  menu.append(sep);

  const state = {
    scopes: { vault: true, inbox: true, plans: true, atlasNews: true, studio: true, sealed: false },
  };
  const switches = new Map();

  for (const sc of SCOPES) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `plus-item plus-scope-item${sc.warn ? ' is-warn' : ''}`;
    row.setAttribute('role', 'menuitemcheckbox');

    const name = document.createElement('span');
    name.className = 'plus-item-name';
    name.textContent = sc.label;

    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.className = 'switch';
    toggle.tabIndex = -1;
    toggle.setAttribute('aria-hidden', 'true');
    toggle.addEventListener('click', (e) => e.preventDefault());

    row.append(name, toggle);
    row.addEventListener('mousedown', (e) => e.preventDefault());
    row.addEventListener('click', async () => {
      state.scopes[sc.key] = !state.scopes[sc.key];
      render();
      await kernelApi.scope.set({ scopes: { [sc.key]: state.scopes[sc.key] } }).catch(() => {});
    });
    switches.set(sc.key, { row, toggle });
    menu.append(row);
  }

  function render() {
    for (const [key, { row, toggle }] of switches) {
      const on = Boolean(state.scopes[key]);
      toggle.checked = on;
      row.setAttribute('aria-checked', String(on));
      row.classList.toggle('is-on', on);
    }
  }

  render();
  kernelApi.scope.get().then((cfg) => {
    if (!cfg?.scopes) return;
    Object.assign(state.scopes, cfg.scopes);
    render();
  }).catch(() => {});

  return { studio, state, render };
}
