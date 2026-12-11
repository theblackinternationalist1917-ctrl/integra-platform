'use strict';
/* Native permission confirmations are scoped to the vault and signed policy shown. */
const { cleanPath, cleanFolder, pathKey } = require('./collab/paths');

function registerPermissionIpc({ ipcMain, dialog, vault, getWindow, service, current, ready }) {
  async function context(creator = false) {
    const root = vault.root, generation = vault.generation;
    const cur = await current();
    if (!cur) throw new Error('This vault is not shared');
    const status = await service.status(cur.id);
    if (!vault.isOpen || vault.root !== root || vault.generation !== generation) throw new Error('Vault changed; try again');
    if (!status.permissionsReady) throw new Error('Wait for verified shared-vault permissions');
    if (creator ? !status.isCreator : !status.isAdmin) throw new Error(creator ? 'Only the creator can designate administrators' : 'Only the creator or a designated administrator can change permissions');
    const policyHash = cur.shared.permissions.hash;
    const recheck = () => {
      if (!vault.isOpen || vault.root !== root || vault.generation !== generation || !cur.shared.permissions.ready || cur.shared.permissions.busy
          || cur.shared.permissions.hash !== policyHash || service.live(cur.id) !== cur.shared) throw new Error('Vault permissions changed; try again');
    };
    return { ...cur, status, recheck };
  }
  async function confirm(ctx, options) {
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: 'warning', buttons: ['Cancel', options.button], defaultId: 0, cancelId: 0,
      message: options.message, detail: options.detail,
    });
    if (response !== 1) throw new Error('Permission change cancelled');
    ctx.recheck();
  }
  const boolean = on => { if (typeof on !== 'boolean') throw new Error('Invalid permission setting'); };

  ipcMain.handle('collab:permissions', async (_event, name) => {
    const root = vault.root, generation = vault.generation;
    await ready;
    if (!vault.isOpen || vault.root !== root || vault.generation !== generation) throw new Error('Vault changed; try again');
    // Word documents and spreadsheets are not carried by shared vaults but are edited in one: same hygiene, no carry check.
    const rel = cleanPath(name) || (typeof name === 'string' && /\.(docx|xlsx|csv|slides)$/i.test(name) && cleanFolder(name));
    if (!rel) throw new Error('Choose a vault file');
    vault.resolve(rel);
    const p = service.permission(root, rel);
    return { shared: Boolean(p.shared), writable: p.allowed === true, readOnly: Boolean(p.readOnly), locked: Boolean(p.locked),
      isAdmin: Boolean(p.isAdmin), isCreator: Boolean(p.isCreator), reason: p.reason || '', policyHash: p.policyHash };
  });
  ipcMain.handle('collab:setAdmin', async (_event, device, on) => {
    boolean(on);
    if (typeof device !== 'string' || !/^[0-9a-f]{64}$/.test(device)) throw new Error('Choose a member device');
    const ctx = await context(true), member = ctx.shared.members().find(m => m.device === device);
    if (!member || member.creator) throw new Error('Choose a non-creator member device');
    const label = `${member.alias}’s device ${device.slice(0, 16)}`;
    await confirm(ctx, { button: on ? 'Appoint administrator' : 'Revoke administrator',
      message: `${on ? 'Appoint' : 'Revoke administrator rights for'} ${label}${on ? ' as administrator' : ''}?`,
      detail: `${on ? 'This specific device can protect files and lock or unlock the vault. It cannot invite or remove members, or appoint administrators.'
        : 'This device loses permission management and lockdown rights. Its ordinary membership stays.'}\n\nDevice key: ${device}` });
    return service.setAdmin(ctx.id, device, on);
  });
  ipcMain.handle('collab:setReadOnly', async (_event, name, on) => {
    boolean(on);
    const rel = cleanPath(name);
    if (!rel) throw new Error('Choose a vault file');
    const ctx = await context();
    if (!ctx.shared.docs.byPath(ctx.shared.bridge.layout()).has(pathKey(rel))) throw new Error('That file is not in this shared vault');
    await confirm(ctx, { button: on ? 'Make read-only' : 'Allow members to edit',
      message: on ? `Make “${rel}” read-only for members?` : `Allow members to edit “${rel}”?`,
      detail: on ? 'Ordinary members cannot change the contents. Administrators may edit the contents. Protection must be cleared before anyone renames or deletes the file.'
        : 'Members may edit, rename, and delete this file again, unless the whole vault is locked.' });
    return service.setReadOnly(ctx.id, rel, on);
  });
  ipcMain.handle('collab:setLocked', async (_event, on) => {
    boolean(on);
    const ctx = await context();
    await confirm(ctx, { button: on ? 'Lock down vault' : 'Unlock vault',
      message: `${on ? 'Lock down' : 'Unlock'} “${ctx.status.name}”?`,
      detail: on ? 'All writing stops, including administrators: no edits, new files, renames, or deletions. Reading remains available. Devices enforce the lock when they receive it; disconnected devices learn it when they reconnect.'
        : 'Writing resumes according to the protected-file permissions. Ordinary members still cannot edit protected files.' });
    return service.setLocked(ctx.id, on);
  });
  ipcMain.handle('collab:setRecovery', async (_event, devices, threshold) => {
    if (!Array.isArray(devices) || devices.length > 16 || !devices.every(d => typeof d === 'string' && /^[0-9a-f]{64}$/.test(d)) || !Number.isSafeInteger(threshold)) throw new Error('Choose recovery members');
    const ctx = await context(true);
    await confirm(ctx, { button: 'Set up recovery', message: `Let ${threshold} of ${devices.length} chosen members restore “${ctx.status.name}” if your device is lost?`,
      detail: 'Each chosen device must confirm it holds the recovery. Only then can any ' + threshold + ' of them, approving by hand, hand the vault to another member. Nobody gets a copy of your administration key, and fewer than ' + threshold + ' members can never do it. Handing the vault over, or changing who is in it, means setting recovery up again.' });
    return require('./collab/quorum').enroll(ctx.shared, devices, threshold);
  });
  ipcMain.handle('collab:recoveryStart', async () => {
    const ctx = await context(true);
    await confirm(ctx, { button: 'Ask to take over', message: `Ask the recovery members to let this device take over “${ctx.status.name}”?`,
      detail: 'Use this only if the vault’s creator can no longer reach their device. The chosen members each have to approve; if enough do, this device becomes the vault’s creator. Nothing changes if they do not.' });
    return require('./collab/quorum').recover(ctx.shared);
  });
  ipcMain.handle('collab:recoveryApprove', async (_event, id) => {
    const ctx = await context(true), request = require('./collab/quorum').status(ctx.shared).requests.find(r => r.id === id);
    if (!request) throw new Error('That request is no longer current');
    const alias = ctx.shared.members().find(m => m.device === request.from)?.alias || 'This member';
    await confirm(ctx, { button: 'Approve', message: `Let ${alias} take over “${ctx.status.name}”?`,
      detail: `${alias}’s device becomes the vault’s creator and your approval is part of the quorum that allows it. Approve only if you are sure the current creator’s device is lost or gone, and you have heard this from ${alias} yourself.` });
    require('./collab/quorum').approve(ctx.shared, id);
    return true;
  });
  ipcMain.handle('collab:recoveryDeny', async (_event, id) => { const ctx = await context(true); require('./collab/quorum').deny(ctx.shared, id); return true; });
  ipcMain.handle('collab:handover', async (_event, device) => {
    if (typeof device !== 'string' || !/^[0-9a-f]{64}$/.test(device)) throw new Error('Choose a member device');
    const ctx = await context(true), member = ctx.shared.members().find(m => m.device === device);
    if (!member || member.creator || member.you) throw new Error('Choose another member');
    const label = `${member.alias}’s device ${device.slice(0, 16)}`;
    await confirm(ctx, { button: 'Hand over the vault', message: `Hand “${ctx.status.name}” over to ${label}?`,
      detail: `That device becomes the vault’s creator: it can appoint administrators, remove members, give powers, choose a recovery continuation and hand the vault on. This device stays a member and loses those rights; its earlier signatures stay valid, but it can no longer sign new key changes, designations or lists. Your administration key is not copied: the other device makes its own. It must be online with the newest Integra, and nothing changes if it does not answer.\n\nDevice key: ${device}` });
    const done = await require('./collab/handover').start(ctx.shared, device);
    service.emit('changed', ctx.id);
    return { generation: done.generation };
  });
  ipcMain.handle('collab:setPower', async (_event, device, kind, on) => {
    boolean(on);
    if (typeof device !== 'string' || !/^[0-9a-f]{64}$/.test(device) || kind !== 'administer') throw new Error('Choose a member device');
    const ctx = await context(true), member = ctx.shared.members().find(m => m.device === device);
    if (!member || member.creator) throw new Error('Choose a non-creator member device');
    const label = `${member.alias}’s device ${device.slice(0, 16)}`;
    await confirm(ctx, { button: on ? 'Let it remove members' : 'Take it back',
      message: on ? `Let ${label} remove members?` : `Take back ${label}’s right to remove members?`,
      detail: on ? 'This administrator can remove people from the vault while you are away, which moves everyone else to a new key. It cannot remove you or other administrators, and it cannot appoint administrators.'
        : 'It can no longer remove members. Its administrator role and ordinary membership stay.' });
    const grants = require('./collab/grantIssue');
    if (on) await grants.offer(ctx.shared, device, kind); else await grants.revoke(ctx.shared, device, kind);
    service.emit('changed', ctx.id);
    return service.status(ctx.id);
  });
  ipcMain.handle('collab:setInvites', async (_event, on) => {
    boolean(on);
    const ctx = await context();
    await confirm(ctx, { button: on ? 'Allow invitations' : 'Cut all invitations',
      message: on ? `Let members of “${ctx.status.name}” invite people?` : `Cut all invitations to “${ctx.status.name}”?`,
      detail: on ? 'Any member can make an invite link again.'
        : 'Nobody can make an invite link, and nobody new can join with one already made. People already in stay. You can turn invitations back on at any time.' });
    return service.setInvites(ctx.id, on);
  });
  ipcMain.handle('collab:setMemberInvites', async (_event, on) => {
    boolean(on);
    const ctx = await context();
    await confirm(ctx, { button: on ? 'Let members invite' : 'Only administrators invite',
      message: on ? `Let every member of “${ctx.status.name}” invite people?` : `Let only administrators invite people to “${ctx.status.name}”?`,
      detail: on ? 'Any member can make an invite link, for the vault or for groups they are in, and pass it on. People can also rejoin with a link from any member.'
        : 'Only the creator and administrators can make invite links. Links members already made stop admitting new people. People already in stay.' });
    return service.setMemberInvites(ctx.id, on);
  });
  ipcMain.handle('collab:setMemberPins', async (_event, on) => {
    boolean(on);
    const ctx = await context();
    await confirm(ctx, { button: on ? 'Let members pin' : 'Only administrators pin',
      message: on ? `Let every member of “${ctx.status.name}” add General Pins?` : `Let only administrators add General Pins in “${ctx.status.name}”?`,
      detail: on ? 'Any member may pin a note for everyone. Only the creator and administrators can unpin.'
        : 'Only the creator and administrators may pin or unpin notes for everyone. Notes already pinned stay pinned.' });
    return service.setMemberPins(ctx.id, on);
  });
}

module.exports = { registerPermissionIpc };
