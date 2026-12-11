/* Signed permission controls. Roles refer to one device, not an editable display name. */
import { plainError as plain } from './dom.js';
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/** A heading, an optional action across from it, and a box its rows go in. */
export function section(root, title, action) {
  const head = el('div', 'share-head'), box = el('div', 'share-box');
  head.append(el('h3', null, title));
  if (action) head.append(action);
  root.append(head, box);
  return box;
}

/** A label, a quieter line under it if any, and a control or value across from it. */
function row(label, detail, control) {
  const node = el(control?.type === 'checkbox' ? 'label' : 'div', 'share-row');
  const text = el('span', 'share-row-text');
  text.append(el('span', 'share-row-label', label));
  if (detail) text.append(el('span', 'share-tag', detail));
  node.append(text);
  if (control) node.append(control);
  return node;
}

/** Main asks before every change, in a native dialog; Cancel there is not an error. */
function act({ collab, setStatus }) {
  return async (control, run, message) => {
    control.disabled = true;
    try { await run(); setStatus(message); }
    catch (error) { if (!/cancelled/.test(plain(error))) setStatus(plain(error)); }
    finally { control.disabled = false; await collab.refresh(); }
  };
}

/** Under the connection line: the lock while it is on, and for administrators the way out. */
export function drawLock(root, ctx) {
  const { api, vault } = ctx;
  if (!vault.locked) return;
  const note = el('div', 'share-lock-message');
  note.append(el('p', null, 'Vault locked. Nobody can edit until an administrator unlocks it.'));
  if (vault.isAdmin) {
    const unlock = el('button', 'share-lock', 'Unlock vault');
    unlock.disabled = !vault.permissionsReady;
    unlock.addEventListener('click', () => act(ctx)(unlock, () => api.collab.setLocked(false), 'Vault unlocked'));
    note.append(unlock);
  }
  root.append(note);
}

/**
 * Read-only files and lockdown. Members see their state; administrators change them here.
 */
export function drawPermissions(root, ctx) {
  const { api, vault } = ctx;
  const run = act(ctx), admin = vault.isAdmin, ready = vault.permissionsReady;
  const files = [...(vault.permissions || [])].sort((a, b) => a.path.localeCompare(b.path));
  const box = section(root, 'Permissions');
  if (!ready) box.append(row('Checking permissions', 'Writing waits until this computer has verified them'));

  let invites;
  if (admin) {
    invites = el('input', 'switch');
    invites.type = 'checkbox';
    invites.setAttribute('role', 'switch');
    invites.checked = !vault.invitesOff;
    invites.disabled = !ready;
    invites.addEventListener('change', () => run(invites, () => api.collab.setInvites(invites.checked),
      invites.checked ? 'Members can invite people again' : 'All invitations are cut'));
  } else invites = el('span', 'share-value', vault.invitesOff ? 'No' : 'Yes');
  box.append(row('Invitations', vault.invitesOff ? 'All invitations are cut' : null, invites));

  let people;
  if (admin) {
    people = el('input', 'switch');
    people.type = 'checkbox';
    people.setAttribute('role', 'switch');
    people.checked = Boolean(vault.memberInvites);
    people.disabled = !ready;
    people.addEventListener('change', () => run(people, () => api.collab.setMemberInvites(people.checked),
      people.checked ? 'Every member can invite people now' : 'Only administrators can invite people now'));
  } else people = el('span', 'share-value', vault.memberInvites ? 'Yes' : 'No');
  box.append(row('Members can invite people', vault.memberInvites ? 'Members can also rejoin with any member’s link' : null, people));

  const readOnly = files.filter(file => file.readOnly), open = files.filter(file => !file.readOnly);
  if (readOnly.length || (admin && open.length)) {
    const list = el('div', 'share-files');
    list.append(el('span', 'share-row-label', 'Read-only for members'));
    for (const file of readOnly) {
      const item = el('div', 'share-file');
      item.append(el('span', 'share-name', file.path));
      if (admin) {
        const clear = el('button', 'share-x', '×');
        clear.title = 'Allow members to edit';
        clear.setAttribute('aria-label', `Allow members to edit ${file.path}`);
        clear.disabled = !ready;
        clear.addEventListener('click', () => run(clear, () => api.collab.setReadOnly(file.path, false), `${file.path} can be edited by members`));
        item.append(clear);
      }
      list.append(item);
    }
    if (admin && open.length) {
      const add = el('select', 'share-add');
      add.setAttribute('aria-label', 'Make a file read-only');
      add.title = 'Administrators can still edit it; clear this before renaming or deleting the file';
      const prompt = el('option', null, readOnly.length ? 'Add a file…' : 'Choose a file…');
      prompt.value = '';
      add.append(prompt);
      for (const file of open) { const option = el('option', null, file.path); option.value = file.path; add.append(option); }
      add.disabled = !ready;
      add.addEventListener('change', () => {
        const path = add.value;
        if (path) run(add, () => api.collab.setReadOnly(path, true), `${path} is read-only for members`);
      });
      list.append(add);
    }
    box.append(list);
  }

  if (admin && !vault.locked) {
    const lock = el('button', 'share-lock', 'Lock vault');
    lock.disabled = !ready;
    lock.addEventListener('click', () => run(lock, () => api.collab.setLocked(true), 'Vault locked — writing is stopped for everyone'));
    box.append(row('Emergency lockdown', 'Stops all writing until unlocked', lock));
  }
}

/**
 * The creator's menu on a member's row. The role is a device's, so a person who joined on two
 * devices with one invite has one Administrator entry per device; then removal.
 */
export function memberEntries(person, ctx) {
  const { api, vault, setStatus, collab, onRemove } = ctx;
  const devices = person.group || [person];
  // An administrator who may remove members (not the creator) is offered removal only, and not of an administrator.
  if (!vault.isCreator) return onRemove && !devices.some(d => d.administrator) ? [{ label: 'Remove from vault…', danger: true, run: () => onRemove(person) }] : [];
  const entries = devices.map(device => ({
    label: devices.length > 1 ? `Administrator · ${device.alias} · ${device.device.slice(0, 8)}` : 'Administrator',
    checked: Boolean(device.administrator),
    disabled: !vault.permissionsReady,
    run: async () => {
      try {
        await api.collab.setAdmin(device.device, !device.administrator);
        setStatus(`${device.alias}’s device ${device.device.slice(0, 16)} ${device.administrator ? 'is no longer an administrator' : 'is now an administrator'}`);
      } catch (error) { if (!/cancelled/.test(plain(error))) setStatus(plain(error)); }
      finally { await collab.refresh(); }
    },
  }));
  for (const device of devices.filter(d => d.administrator)) entries.push({
    label: devices.length > 1 ? `Can remove members · ${device.alias} · ${device.device.slice(0, 8)}` : 'Can remove members',
    checked: Boolean(device.manager), disabled: !vault.permissionsReady,
    run: async () => {
      try { await api.collab.setPower(device.device, 'administer', !device.manager); setStatus(`${device.alias}’s device ${device.manager ? 'can no longer remove members' : 'can now remove members'}`); }
      catch (error) { if (!/cancelled/.test(plain(error))) setStatus(plain(error)); }
      finally { await collab.refresh(); }
    },
  });
  entries.push('-', { label: devices.length > 1 ? 'Hand the vault over…' : 'Hand the vault over…', run: async () => {
    const target = devices.find(d => d.online) || devices[0];
    try { await api.collab.handover(target.device); setStatus(`${target.alias}’s device is now the vault’s creator`); }
    catch (error) { if (!/cancelled/.test(plain(error))) setStatus(plain(error)); }
    finally { await collab.refresh(); }
  } });
  if (onRemove) entries.push('-', { label: 'Remove from vault…', danger: true, run: () => onRemove(person) });
  return entries;
}

/** What a member's copy of the vault is doing, in a word (collab/receipts.js), shown beside who is online. */
export function copyTag(replica) {
  if (!replica) return '';
  if (replica.state === 'complete') return 'complete copy';
  if (replica.state === 'verified') return 'in sync';
  if (replica.state === 'syncing') return 'syncing';
  if (replica.state === 'offline') return replica.complete ? 'complete copy' : replica.matched ? 'was in sync' : '';
  return '';
}
