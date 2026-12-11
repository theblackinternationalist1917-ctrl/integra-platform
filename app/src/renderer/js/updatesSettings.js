/*
 * Settings → Updates: the versions Integra is built on, what is newer, and — on the Mac that has
 * Integra's source — one button that upgrades them, tests everything, and installs on restart only
 * if every test passed (src/main/updates.js runs scripts/upgrade.js). The models are not listed:
 * they are fixed, because the verifier was measured on exactly these.
 */
import { el, section, row, button } from './settingRows.js';
import { appUpdatesSection } from './appUpdatesSettings.js';

const ROWS = [['electron', 'Electron'], ['codemirror', 'Editor'], ['ripgrep', 'ripgrep'],
  ['numpy', 'numpy'], ['sentencepiece', 'sentencepiece'], ['typesafe-sdk', 'Jev SDK']];

/** The Updates page; `api` is window.integra.updates. */
export async function updatesPage(api) {
  const page = el('div', 'updates');
  const actions = el('div', 'setting-actions');
  const note = el('small', 'setting-note'); note.setAttribute('role', 'status');
  let status = await api.status(), latest = {};
  const cells = {};
  const rows = ROWS.map(([key, label]) => { cells[key] = el('span', 'update-version'); return row(label, null, cells[key]); });

  const render = () => {
    for (const [key] of ROWS) {
      const now = status.versions[key], newest = latest[key], cell = cells[key];
      cell.replaceChildren(now || '—');
      if (newest && now) cell.append(newest === now ? el('small', null, ' · latest') : el('b', null, ` → ${newest}`));
    }
    upgrade.disabled = status.running;
    actions.replaceChildren(check, ...(status.canUpgrade ? [upgrade] : []), ...(status.staged && !api.app ? [restart] : []));
    restore.hidden = !status.previous;
  };

  const check = button('Check dependencies', async () => {
    check.disabled = true; note.textContent = 'Checking…';
    try {
      const result = await api.check();
      latest = result.latest;
      const behind = ROWS.filter(([key]) => latest[key] && status.versions[key] && latest[key] !== status.versions[key]).length;
      note.textContent = result.electronSupported === false ? 'This Electron version no longer receives security updates.'
        : behind ? `${behind} newer version${behind === 1 ? '' : 's'} available` : 'Dependencies are up to date';
    } catch (e) { note.textContent = e.message; }
    check.disabled = false; render();
  });
  const upgrade = button('Upgrade', async () => {
    if (!window.confirm('Upgrade, rebuild and test everything? It takes about 15 minutes; Integra stays usable meanwhile. Nothing changes unless every test passes.')) return;
    status = { ...status, running: true }; render();
    const off = api.onProgress(p => {
      if (p.status === 'start') note.textContent = p.step + '…';
      if (p.status === 'failed') note.textContent = p.detail;
    });
    try {
      const result = await api.upgrade();
      note.textContent = result.ok ? 'Upgraded and tested. Restart Integra to use it.' : (result.last?.detail || 'The upgrade failed; nothing was changed.');
    } catch (e) { note.textContent = e.message; }
    off(); status = await api.status(); render();
  });
  const restart = button('Restart to update', () => api.restart());
  const restore = button('Restore previous version', () => {
    if (window.confirm('Restore the previous version and restart Integra?')) api.restore();
  }, 'quiet-action');

  if (status.running) note.textContent = 'An upgrade is running…';
  render();
  page.append(...(api.app ? [await appUpdatesSection(api.app)] : []),
    section(null, actions, note), section('Dependencies', ...rows), restore);
  return page;
}
