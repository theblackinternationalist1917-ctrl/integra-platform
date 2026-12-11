'use strict';
const keys = require('../collab/keys');
const groups = require('../collab/groups');
const dms = require('../collab/dms');

// Resolve the selected chat in main; never trust a renderer-supplied name or key.
function callScope(shared, channel = '') {
  if (typeof channel !== 'string' || (channel && !/^(dm:)?[0-9a-f]{32}$/.test(channel))) throw new Error('Invalid call group');
  if (!channel) return { name: 'Everyone', stamp: '', secret: keys.derive(shared.key, 'integra/call/auth/v1') };
  if (channel.startsWith('dm:')) return dmScope(shared, channel.slice(3));
  const group = groups.readGroups(shared.docs.index).find(g => g.id === channel);
  const person = shared.roster.entry(shared.device.publicKey.toString('hex'));
  if (!group || (!shared.permissions.isAdmin() && (!person || !group.people.includes(groups.personOf(person))))) {
    throw new Error('You no longer have access to this group');
  }
  const key = groups.openKey(shared.docs.index, group, group.epoch, shared.device);
  if (!key) throw new Error('This group is still connecting. Try again in a moment.');
  const secret = keys.derive(shared.key, `integra/call/group/${channel}/${group.epoch}/v1`, 32, key);
  key.fill(0);
  return { name: group.name, secret, stamp: JSON.stringify([group.id, group.epoch, group.checks[group.epoch], group.people]) };
}
// A call to people: its secret comes from the conversation's key, which only its own devices hold.
function dmScope(shared, id) {
  const conv = dms.readDms(shared.docs.index).find((c) => c.id === id);
  const person = shared.roster.entry(shared.device.publicKey.toString('hex'));
  if (!conv || !person || !conv.people.includes(groups.personOf(person))) throw new Error('You are not in this conversation');
  const key = dms.openKey(shared.docs.index, conv, shared.device);
  if (!key) throw new Error('This conversation is still connecting. Try again in a moment.');
  const secret = keys.derive(shared.key, `integra/call/dm/${id}/v1`, 32, key);
  key.fill(0);
  return { name: 'Private call', secret, stamp: JSON.stringify([id, conv.check, conv.people]) };
}
module.exports = { callScope };
