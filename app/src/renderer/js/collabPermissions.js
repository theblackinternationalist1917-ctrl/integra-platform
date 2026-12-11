/* Permission hints in the window. Main and the network validate every write independently. */
const pathKey = path => String(path || '').replace(/\\/g, '/').normalize('NFC').toLowerCase();

export function permissionFor(vault, path) {
  if (!vault) return { shared: false, writable: true, readOnly: false, locked: false, reason: '' };
  const readOnly = Boolean(vault.permissions?.find(file => pathKey(file.path) === pathKey(path))?.readOnly);
  const locked = Boolean(vault.locked);
  let reason = '';
  if (vault.paused) reason = `Shared vault paused: ${vault.paused}`;
  else if (vault.permissionsReady !== true) reason = 'Waiting for shared-vault permissions';
  else if (locked) reason = 'Vault locked — an administrator must unlock it before anyone can edit';
  else if (vault.networkReadOnly) reason = 'Network library — administrators and selected contributors may edit';
  else if (readOnly && !vault.isAdmin) reason = 'Read-only — an administrator protects this file';
  return { shared: true, writable: !reason, readOnly, locked, isAdmin: Boolean(vault.isAdmin),
    isCreator: Boolean(vault.isCreator), policyHash: vault.policyHash, reason };
}
