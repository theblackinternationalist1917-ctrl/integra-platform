/*
 * Settings → Vaults: the remembered vaults (open one; forget one, keeping its folder), the three
 * ways to another — a folder, a new shared vault, an invite — and the two settings shared vaults
 * have: the name members see, and opening Integra at login so they keep syncing; where saved web pages and news
 * notes go (saveFolderSettings.js). Last, finding the
 * assistant's tasks again after a vault was moved to another disk.
 *
 * Opening goes through the main process here; the window then catches up through the
 * `integra:vault-opened` event, which app.js answers the same way as its own Open button.
 * Sharing the open vault, its members and invites, is the title bar's Social panel.
 */
import { el, section, row, toggle, button, plainError } from './settingRows.js';
import { saveFoldersSection } from './saveFolderSettings.js';
import { centreViews } from './centreViews.js';

/** `~/Documents/Notes/Vault` as `~/Documents/Notes`: where it is, without the name repeated. */
function where(root) {
  const parts = root.replace(/^\/Users\/[^/]+/, '~').split('/').slice(0, -1);
  return parts.length <= 3 ? parts.join('/') : '…/' + parts.slice(-2).join('/');
}

export async function vaultsPage(integra, close) {
  const page = el('div');
  const note = el('small', 'setting-note'); note.setAttribute('role', 'status');
  const say = (text) => { note.textContent = text; };
  const { recent, last } = await integra.vault.recent();
  const state = integra.collab ? await integra.collab.state().catch(() => null) : null;
  const opened = (root) => { window.dispatchEvent(new CustomEvent('integra:vault-opened', { detail: root })); close(); };
  // Before main switches: an edit still waiting to save belongs to the vault it was typed in.
  const leaving = async () => { const wait = []; window.dispatchEvent(new CustomEvent('integra:vault-leaving', { detail: { wait } })); await Promise.all(wait); };

  const list = el('ul', 'vault-list');
  for (const root of recent) {
    const name = root.split('/').pop() || root;
    const open = button('', async () => {
      try { await leaving(); opened(await integra.vault.open(root)); } catch (e) { say(plainError(e)); }
    }, 'vault-choice');
    open.title = root;
    open.append(el('strong', null, name), el('small', null, where(root)));
    const item = el('li'); item.append(open); list.append(item);
    if (root === last) { open.disabled = true; open.append(el('span', 'vault-current', 'Open')); continue; }
    const forget = button('×', async () => {
      try { await integra.vault.forget(root); item.remove(); say(''); } catch (e) { say(plainError(e)); }
    }, 'vault-remove');
    forget.title = 'Remove from list; keep files';
    forget.setAttribute('aria-label', `Remove ${name} from the list`);
    item.append(forget);
  }

  // The name members see: asked for before a new shared vault, and changed in its row below.
  const alias = el('input');
  Object.assign(alias, { type: 'text', maxLength: 40, spellcheck: false, placeholder: 'Not set', value: state?.alias || '' });
  alias.addEventListener('change', async () => {
    try { alias.value = await integra.collab.setAlias(alias.value); say('Name saved'); } catch (e) { say(plainError(e)); }
  });

  const actions = el('div', 'setting-actions');
  actions.append(button('Open folder…', async () => {
    try { await leaving(); const root = await integra.vault.pick(); if (root) opened(root); } catch (e) { say(plainError(e)); }
  }));
  if (state) {
    actions.append(button('Networks…', () => { close(); centreViews.open('networks').catch(e => say(plainError(e))); }));
  }
  page.append(section(null, ...(recent.length ? [list] : []), actions));

  if (state) {
    const rows = [row('Display name', 'Visible to network and workspace members', alias)];
    {
      rows.push(row('Open at login', 'Sync network workspaces in the background', toggle(state.openAtLogin === true, async (on, box) => {
        try { await integra.collab.setOpenAtLogin(on); say(on ? 'Background launch enabled' : ''); }
        catch (e) { box.checked = !on; say(plainError(e)); }
      })));
    }
    page.append(section('Networks', ...rows));
  }
  // Encryption is offered once, when a folder first becomes a vault; this is the way to it afterwards.
  page.append(section(null, row('Encryption', 'Turn a plain folder into an encrypted vault',
    button('Encrypt a folder…', async () => {
      try { if (await integra.vault.encryptFolder()) { say('Continue in the launch window'); } } catch (e) { say(plainError(e)); }
    }))));
  page.append(await saveFoldersSection(integra, say));
  // A vault moved to another disk loses track of its assistant tasks (a rename on the same disk does not).
  page.append(section(null, row('Task recovery', 'Restore task history after moving a vault',
    button('Recover tasks…', async () => {
      try { if (await integra.assistant.relocateTasks()) say('Tasks recovered'); } catch (e) { say(plainError(e)); }
    }))));
  page.append(note);
  return page;
}
