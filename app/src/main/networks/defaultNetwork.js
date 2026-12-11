'use strict';
// A local collection: the legacy workspaces retain their own membership and signed data.
const ID = 'default', NAME = 'Default network';
function summary(workspaces) {
  return { id: ID, name: NAME, collection: true, workspaces,
    about: 'Your shared vaults.',
    waiting: false, cacheReady: workspaces.some(w => w.cacheReady), offline: workspaces.every(w => w.offline), paused: '',
    peers: workspaces.reduce((n, w) => n + w.peers, 0) };
}
function state(group) {
  if (!group) throw new Error('No legacy workspaces are registered');
  return { ...group, profile: { version: 1, name: NAME, about: group.about, contributors: [], revision: 0 },
    resources: [], members: [], canManage: false, canEdit: false, creator: false, peopleCount: 0, blocked: '' };
}
module.exports = { ID, NAME, summary, state };
