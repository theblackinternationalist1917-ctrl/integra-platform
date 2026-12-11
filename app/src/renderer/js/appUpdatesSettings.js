/*
 * Settings → Updates → Integra: is a newer Integra released, what changes, and installing it
 * (src/main/appUpdates.js). The summary is a model's reading of the notes, so it is labelled with
 * the model and the notes themselves are one click away.
 */
import { el, section, row, button, toggle } from './settingRows.js';

const WORDS = {
  idle: () => '', checking: () => 'Checking…', current: () => 'Integra is up to date',
  available: s => `Integra ${s.version} is available`,
  downloading: s => `Downloading Integra ${s.version}… ${s.progress || 0}%`,
  ready: s => `Integra ${s.version} is ready to install`,
  waiting: () => 'Installs when the assistant finishes its task',
  installing: () => 'Installing…',
  failed: s => s.error || 'Update failed',
};

/** The section; `api` is window.integra.updates.app. */
export async function appUpdatesSection(api) {
  let status = await api.status();
  const version = el('span', 'update-version');
  const note = el('small', 'setting-note'); note.setAttribute('role', 'status');
  const actions = el('div', 'setting-actions');
  const summary = el('div', 'update-summary');
  const auto = toggle(status.automatic, async on => { status = await api.setAutomatic(on); render(); });

  // A private release repository is read with a token this computer holds: one row, written only.
  let tokenSaved = status.private ? Boolean((await api.releaseToken('status')).saved) : false;
  const tokenInput = el('input', 'release-token-input');
  Object.assign(tokenInput, { type: 'password', autocomplete: 'off', spellcheck: false, placeholder: 'Enter a read-only GitHub token' });
  tokenInput.setAttribute('aria-label', 'Release token');
  const tokenState = el('small', 'setting-note'); tokenState.setAttribute('role', 'status');
  const tokenActions = el('div', 'setting-actions');
  const tokenSave = button('Save token', async () => {
    const value = tokenInput.value.trim();
    if (!value) { tokenState.textContent = 'Enter a token.'; return; }
    tokenSave.disabled = true;
    try {
      tokenSaved = Boolean((await api.releaseToken('save', value)).saved);
      tokenInput.value = ''; tokenState.textContent = 'Token saved. Check for updates to verify access.';
    } catch (e) { tokenState.textContent = e.message; }
    finally { tokenSave.disabled = false; renderToken(); }
  });
  const tokenForget = button('Remove', async () => {
    try { tokenSaved = !Boolean((await api.releaseToken('forget')).saved); tokenState.textContent = 'Removed.'; }
    catch (e) { tokenState.textContent = e.message; }
    finally { renderToken(); }
  }, 'quiet-action');
  tokenActions.append(tokenSave, tokenForget);
  function renderToken() { tokenState.textContent ||= ''; tokenForget.hidden = !tokenSaved; tokenSave.textContent = tokenSaved ? 'Replace token' : 'Save token'; }

  const run = action => async () => { try { await action(); } catch (e) { note.textContent = e.message; } };
  const check = button('Check for updates', run(() => api.check()));
  const download = button('Download', run(() => api.download()));
  const install = button('Restart to update', run(() => api.install()));
  const page = button('View release', run(() => api.openPage()), 'quiet-action');

  function render() {
    version.replaceChildren(status.current || '—');
    if (status.version && status.state !== 'current') version.append(el('b', null, ` → ${status.version}`));
    note.textContent = (WORDS[status.state] || WORDS.idle)(status);
    const ready = status.state === 'ready' || status.staged;
    check.disabled = ['checking', 'downloading', 'installing'].includes(status.state);
    actions.replaceChildren(check,
      ...(status.state === 'available' && status.mode !== 'notice' ? [download] : []),
      ...(status.state === 'available' && status.mode === 'notice' && status.page ? [page] : []),
      ...(ready && status.state !== 'waiting' && status.state !== 'installing' ? [install] : []));
    summary.replaceChildren();
    if (status.summary?.text) {
      summary.append(el('p', 'update-summary-text', status.summary.text), el('small', null, `Summary by ${status.summary.by}`));
    }
    if (status.notes && status.state !== 'current') {
      const notes = el('details', 'update-notes');
      notes.append(el('summary', null, 'Release notes'), el('div', 'update-notes-text', status.notes));
      summary.append(notes);
    }
  }

  const tokenBox = el('div', 'release-token');
  tokenBox.append(tokenInput, tokenActions, tokenState);
  const box = section('Integra', row('Version', null, version),
    ...(status.private ? [row('Release token',
      'A read-only GitHub token is required for private releases. It is stored on this device and is not displayed.',
      tokenBox)] : []),
    row('Update automatically', status.mode === 'notice'
      ? 'Check automatically; install updates manually'
      : 'Install on quit after assistant tasks finish', auto),
    actions, note, summary);
  if (status.private) renderToken();
  // Settings pages are rebuilt on each visit: once this one has been shown and is gone, stop listening.
  let shown = false;
  const off = api.onChange(value => {
    if (box.isConnected) shown = true; else if (shown) return off();
    status = value; render();
  });
  render();
  return box;
}
