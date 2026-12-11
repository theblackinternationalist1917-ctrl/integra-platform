/*
 * Vault packages from the vault menu (plan 06 §5.9): Import vault…, Export vault…
 * One small dialog in the Join dialog's style asks for the passphrase. Export suggests one (a package leaves this
 * computer), and offers "No passphrase" as a quiet text button.
 */
import { el, plainError as plain } from './dom.js';

/** Ask for a passphrase. `twice` for a new one. Resolves to { passphrase } or { passphrase: null } for none, or null if cancelled. */
function askPassphrase({ title, action, twice = false, allowNone = false, note = '' }) {
  return new Promise((resolve) => {
    const dialog = el('dialog', 'settings-dialog join-vault vault-package');
    const head = el('header', 'settings-head');
    const h = el('h3', null, title);
    const shut = el('button', 'settings-icon settings-close', '×'); shut.type = 'button'; shut.setAttribute('aria-label', 'Close');
    head.append(h, shut);
    const form = el('form', 'settings-scroll join-vault-form'); form.noValidate = true;
    const field = (label) => { const l = el('label', null, label); const i = el('input'); i.type = 'password'; i.autocomplete = 'off'; i.maxLength = 1024; l.append(i); return [l, i]; };
    const [l1, first] = field('Passphrase');
    const [l2, second] = field('Again');
    const status = el('p', 'join-vault-status'); status.setAttribute('role', 'status');
    const actions = el('div', 'join-vault-actions');
    const none = el('button', 'vault-package-none', 'No passphrase'); none.type = 'button'; none.hidden = !allowNone;
    const cancel = el('button', null, 'Cancel'); cancel.type = 'button';
    const ok = el('button', 'settings-save', action); ok.type = 'submit';
    actions.append(none, cancel, ok);
    form.append(l1, ...(twice ? [l2] : []), ...(note ? [el('p', null, note)] : []), status, actions);
    dialog.append(head, form); document.body.append(dialog);
    let answer = null;
    const finish = (value) => { answer = value; dialog.close(); };
    shut.addEventListener('click', () => finish(null)); cancel.addEventListener('click', () => finish(null));
    none.addEventListener('click', () => finish({ passphrase: null }));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!first.value) { status.textContent = 'Enter a passphrase'; first.focus(); return; }
      if (twice && first.value !== second.value) { status.textContent = 'The two do not match'; second.focus(); return; }
      finish({ passphrase: first.value });
    });
    dialog.addEventListener('close', () => { first.value = ''; second.value = ''; dialog.remove(); resolve(answer); });
    dialog.showModal(); first.focus();
  });
}

/** Export the open vault. */
export async function exportVault(api, setStatus) {
  const secret = await askPassphrase({ title: 'Export vault', action: 'Export…', twice: true, allowNone: true, note: 'Without the passphrase the package cannot be opened.' });
  if (!secret) return;
  try {
    const done = await api.packages.export(secret);
    if (done) setStatus?.(`Exported ${done.files} files`);
  } catch (error) { setStatus?.(plain(error)); }
}

async function withSecret(picked) {
  if (!picked.sealed) return {};
  return askPassphrase({ title: `Import “${picked.name}”`, action: 'Import' });
}

/** Choose a destination after the package has been selected. */
function askDestination(picked, current) {
  return new Promise((resolve) => {
    const dialog = el('dialog', 'settings-dialog join-vault vault-package');
    dialog.setAttribute('aria-label', 'Import vault');
    const head = el('header', 'settings-head');
    const shut = el('button', 'settings-icon settings-close', '×');
    shut.type = 'button'; shut.setAttribute('aria-label', 'Close');
    head.append(el('h3', null, 'Import vault'), shut);
    const body = el('div', 'settings-scroll join-vault-form');
    body.append(el('p', null, `Where would you like to import “${picked.name}”?`));
    const choices = el('div', 'vault-package-destinations');
    const create = el('button', 'settings-save', 'Create a new vault'); create.type = 'button';
    const add = el('button', null, 'Add to current vault'); add.type = 'button'; add.disabled = !current;
    choices.append(create, add);
    body.append(choices, el('p', null, current
      ? 'Adding to the current vault puts the files in a new folder.'
      : 'Open a vault first to add files to it.'));
    const actions = el('div', 'join-vault-actions');
    const cancel = el('button', null, 'Cancel'); cancel.type = 'button';
    actions.append(cancel); body.append(actions);
    dialog.append(head, body); document.body.append(dialog);
    let answer = null;
    const finish = (value) => { answer = value; dialog.close(); };
    create.addEventListener('click', () => finish('new'));
    add.addEventListener('click', () => finish('current'));
    shut.addEventListener('click', () => finish(null)); cancel.addEventListener('click', () => finish(null));
    dialog.addEventListener('close', () => { dialog.remove(); resolve(answer); });
    dialog.showModal(); create.focus();
  });
}

/** Import a selected package into a new or current vault. Returns a new root to switch to, or null. */
export async function importPackage(api, setStatus, { picked = null, current = null } = {}) {
  try {
    picked ||= await api.packages.pick();
    if (!picked) return null;
    const destination = await askDestination(picked, current);
    if (!destination) return null;
    const secret = await withSecret(picked);
    if (!secret) return null;
    const input = { token: picked.token, ...secret };
    if (destination === 'new') {
      const done = await api.packages.open(input);
      if (!done) return null;
      setStatus?.(`${done.files} files in the new vault`);
      return done.root;
    }
    const done = await api.packages.import(input);
    if (done) setStatus?.(`${done.files} files in ${done.folder}${done.renamed ? ` (${done.renamed} renamed to keep yours)` : ''}`);
    return null;
  } catch (error) { setStatus?.(plain(error)); return null; }
}
