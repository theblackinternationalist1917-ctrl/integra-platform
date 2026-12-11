'use strict';
/*
 * A device that joined on a group invite code asks to be put in the code's groups (inviteClaims.js). The ask is
 * saved with the vault's registry entry and posted whenever the vault's index changes and the groups do not have this
 * person yet — it may be lost to the first sync with the creator, and the creator may be away for days. Once the groups
 * list the person (or no named group exists any more) it is forgotten.
 */
const claims = require('./inviteClaims');

function watch(service, id, shared, saved) {
  if (!saved) return;
  let done = false, posts = 0; // a named group deleted meanwhile would be asked for again and again: a few tries a run, then rest
  const look = () => {
    const doc = shared.docs?.index;
    if (done || shared.disabled || !doc || !shared.roster.entry(shared.device.publicKey.toString('hex'))) return;
    try {
      if (claims.satisfied(doc, saved) && doc.share.has('groups') && require('./groups').readGroups(doc).some((g) => saved.groups.includes(g.id))) {
        done = true;
        service.registry.clearClaim(id).catch(() => {});
      } else if (posts < 4 && claims.writeClaim(doc, saved)) posts += 1;
    } catch (error) { shared.emit('problem', error); }
  };
  shared.on('doc', (docId) => { if (docId === 'index') look(); });
  shared.on('peers', look);
  look();
}

module.exports = { watch };
