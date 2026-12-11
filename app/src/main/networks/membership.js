'use strict';
// One confirmation path for network and workspace membership, including paused workspaces.
async function leaveMembership({ networks, id, dialog, window, leave, workspaceOnly = false }) {
  const entry = (await networks.entries()).find(([key]) => key === id);
  if (!entry) throw new Error('You are not a member of this network');
  const listed = await networks.list(), group = listed.find(n => n.collection && n.workspaces.some(w => w.id === id));
  if (workspaceOnly && !group) throw new Error('Choose a workspace inside the Default network');
  const item = group?.workspaces.find(w => w.id === id) || listed.find(n => n.id === id);
  const kind = group ? 'workspace' : 'network', creator = networks.service.live(id)?.permissions.isCreator;
  const { response } = await dialog.showMessageBox(window, { type: 'warning', buttons: ['Cancel', `Leave ${kind}`], defaultId: 0, cancelId: 0,
    message: `Leave “${item?.name || entry[1].name}”?`,
    detail: `You will stop receiving ${kind} updates and will need an invite to return. What you published stays listed for other members; vault templates can be fetched only from members who already have them. Only this ${kind} membership is removed; local workspace files and other networks are kept.`
      + (creator ? `\n\nYou created this ${kind}. Leaving forgets this computer’s creator key, so it will no longer be able to appoint administrators or restore creator access by rejoining.` : '') });
  if (response !== 1) return { left: false };
  await leave(id); return { left: true };
}
module.exports = { leaveMembership };
