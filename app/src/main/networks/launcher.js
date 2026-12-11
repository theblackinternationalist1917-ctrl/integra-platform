'use strict';
// All launcher channels keep the launcher's sender check; invites and membership never touch a solo vault.
function registerNetworkLauncher({ handle, networks, open, leave, dialog, getLauncher }) {
  handle('launcher:networks', async () => ({ networks: await networks.list(), alias: (await networks.service.registry.read()).alias || '' }));
  handle('launcher:networkOpen', async id => {
    if (!(await networks.list()).some(n => n.id === id || n.workspaces?.some(w => w.id === id))) throw new Error('Join this network first');
    open(id); return { opened: true };
  });
  handle('launcher:networkJoin', async input => {
    const id = await networks.join(input || {}); open(id); return { id };
  });
  handle('launcher:networkLeave', id => require('./membership').leaveMembership({ networks, id, leave, dialog, window: getLauncher() }));
}
module.exports = { registerNetworkLauncher };
