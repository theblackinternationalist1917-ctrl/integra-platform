/* Join an invite from the vault menu without leaving the app. */
import { el, plainError } from './dom.js';

export function joinVault(api, returnFocus) {
  const existing = document.querySelector('.join-vault');
  if (existing?.open) { existing.querySelector('textarea').focus(); return existing; }
  existing?.remove();
  const dialog = el('dialog', 'settings-dialog join-vault');
  dialog.setAttribute('aria-labelledby', 'join-vault-title');
  const head = el('header', 'settings-head');
  const title = el('h3', null, 'Connect with a code'); title.id = 'join-vault-title';
  const shut = el('button', 'settings-icon settings-close', '×');
  shut.type = 'button'; shut.setAttribute('aria-label', 'Close');
  head.append(title, shut);
  const form = el('form', 'settings-scroll join-vault-form'); form.noValidate = true;
  const inviteLabel = el('label', null, 'Invite code');
  const invite = el('textarea'); invite.rows = 3; invite.maxLength = 600;
  invite.spellcheck = false; invite.autocomplete = 'off'; invite.placeholder = 'Paste the code you were sent';
  inviteLabel.append(invite);
  const preview = el('p', 'join-vault-preview'); preview.setAttribute('role', 'status');
  const aliasLabel = el('label', null, 'Your name');
  const alias = el('input'); alias.maxLength = 40; alias.spellcheck = false; alias.autocomplete = 'off';
  alias.placeholder = 'How others will see you'; aliasLabel.append(alias);
  const note = el('p', null, 'Network codes open Networks. Contact codes connect you privately. Your current vault stays open.');
  const status = el('p', 'join-vault-status'); status.setAttribute('role', 'status');
  const actions = el('div', 'join-vault-actions');
  const cancel = el('button', null, 'Cancel'); cancel.type = 'button';
  const submit = el('button', 'settings-save', 'Connect'); submit.type = 'submit'; submit.disabled = true;
  actions.append(cancel, submit);
  form.append(inviteLabel, preview, aliasLabel, note, status, actions);
  dialog.append(head, form); document.body.append(dialog);
  let busy = false, valid = false, direct = false, checking = 0;
  const ready = () => { submit.disabled = busy || !valid || !alias.value.trim(); };
  const close = () => { if (!busy) dialog.close(); };
  shut.addEventListener('click', close); cancel.addEventListener('click', close);
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    checking++; invite.value = ''; dialog.remove();
    if (!document.querySelector('.join-vault[open]')) returnFocus?.focus();
  });

  invite.addEventListener('input', async () => {
    const ticket = ++checking, text = invite.value.trim();
    valid = false; ready(); status.textContent = '';
    preview.classList.remove('is-error');
    preview.textContent = text ? 'Checking invite…' : '';
    if (!text) return;
    const result = await api.collab.inspectInvite(text).catch(error => ({ error: plainError(error) }));
    if (ticket !== checking || !dialog.open) return;
    valid = !result.error; direct = Boolean(result.direct);
    preview.classList.toggle('is-error', !valid);
    preview.textContent = result.error || (direct ? `Contact code from “${result.name}”` : `Invite to “${result.name}”`);
    ready();
  });
  alias.addEventListener('input', ready);
  api.collab.state().then(state => {
    if (dialog.open && !alias.value) { alias.value = state.alias || ''; ready(); }
  }).catch(() => {});

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !valid || !alias.value.trim()) return;
    busy = true; ready();
    for (const control of [invite, alias, cancel, shut]) control.disabled = true;
    status.textContent = 'Joining…';
    try {
      const wait = [];
      await Promise.all(wait);
      const root = await api.collab.join(invite.value.trim(), alias.value.trim());
      if (root?.direct) { status.textContent = `Connected with ${root.name}`; setTimeout(() => dialog.close(), 900); }
      else if (root?.network) { window.dispatchEvent(new CustomEvent('integra:open-network', { detail: root.id })); dialog.close(); }
      else if (root) {
        window.dispatchEvent(new CustomEvent('integra:vault-opened', { detail: root }));
        dialog.close();
      } else status.textContent = '';
    } catch (error) { status.textContent = plainError(error); }
    finally {
      busy = false;
      for (const control of [invite, alias, cancel, shut]) control.disabled = false;
      ready();
    }
  });
  dialog.showModal(); invite.focus();
  return dialog;
}
