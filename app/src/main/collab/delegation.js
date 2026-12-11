'use strict';
/*
 * Delegated invitations on a live vault: how the creator-signed grant set (grantSet.js) reaches every
 * device, and is kept.
 *
 * The set crosses as a GRANT_SET frame before AUTH, because the other side needs it to read our
 * credential — a member admitted through a delegate cannot be verified without the list its delegate
 * was named in. That is safe before the vault key is proved: the frame carries no content and has no
 * force unless the creator's admin key signed it, which is checked here, so a stranger can neither
 * invent a delegate nor forge a revocation. Newer generations replace older ones whole (grantSet.accept);
 * two different lists at one generation mean the creator's key signed both, and end the connection.
 *
 * A dropped grant stops *future* admissions under it (roster.setGrantSet). Removing a member who is
 * already in is a separate, explicit act (removal.js) — the set never unseats anyone by itself.
 */
const sets = require('./grantSet');
const { verified, payload, accept } = require('./grantAccept');

/** Read this vault's stored set. A file that is not the creator's signed list is ignored, never trusted. */
async function load(shared) {
  shared.grantSet = null;
  try {
    const raw = await sets.loadRawSet(sets.setFile(shared.dataDir, shared.id));
    if (raw && verified(shared, raw)) shared.grantSet = raw;
  } catch { /* unreadable: treated as no delegation until a peer sends it again */ }
  await require('./receipts').load(shared);
  await require('./quorum').load(shared);
  shared.on('peers', () => { if (shared.grantOffers?.size) require('./grantIssue').sendOffers(shared); });
}

/** A GRANT_SET or GRANT frame. (GRANT: powers offered and signed — grantIssue.js.) Throws, which ends the connection, for anything the creator did not sign. */
function receive(shared, bytes, peer = null, type = 'GRANT_SET', header = {}) {
  if (type === 'GRANT') return require('./grantIssue').onGrant(shared, peer, header, bytes);
  if (type === 'AUTHORITY' || type === 'HANDOVER') return require('./handover').receive(shared, bytes, peer, type, header);
  if (type === 'RECEIPT') return require('./receipts').receive(shared, peer, bytes);
  if (type === 'QUORUM') return require('./quorum').receive(shared, peer, header, bytes);
  let raw;
  try { raw = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { throw new Error('Invalid invite grant set'); }
  return accept(shared, raw);
}

/** The code a member invites with. Any member may by default; the vault's signed `invitesOff` permission cuts it. */
async function memberCode(service, id, secret, name, adminPublicKey) {
  const device = require('./keys').deviceFor(await service.secrets.device(), id);
  return require('./admission').vouchedInviteCode(id, device, { key: secret.key, epoch: secret.epoch, adminPublicKey, name });
}

/** A member's code with a purpose (inviteClaims.js): groups to join, or a direct space for two. */
async function purposeCode(service, id, secret, name, adminPublicKey, { direct = false, groups = [] } = {}) {
  const shared = service.open.get(id).shared, kind = (await service.registry.read()).vaults[id]?.kind;
  if (direct !== (kind === 'direct')) throw new Error(direct ? 'That is not a direct space' : 'A direct space is for two people');
  if (direct && (groups.length || new Set(shared.members().map((m) => m.creator ? 'creator' : m.invite)).size > 1)) throw new Error('A direct space is for two people');
  const all = require('./groups').readGroups(shared.docs.index), known = new Set(all.map((g) => g.id));
  if (!groups.every((g) => known.has(g))) throw new Error('That group no longer exists');
  // A member who is not an administrator may invite only into groups they belong to (inviteClaims.js checks it again when the claim is applied).
  const me = require('./groups').personOf(shared.roster.entry(shared.device.publicKey.toString('hex')) || {});
  if (groups.length && !shared.permissions.isAdmin() && !groups.every((g) => all.find((x) => x.id === g).people.includes(me))) throw new Error('You can invite people only into groups you are in');
  const device = require('./keys').deviceFor(await service.secrets.device(), id);
  return require('./inviteClaims').purposeCode(id, device, { key: secret.key, epoch: secret.epoch, adminPublicKey, name, direct, groups });
}

/** Whether a saved credential is usable: a device that joined through a member's invite waits to learn that member. */
async function savedAdmissible(service, id, adminPublicKey, secret, device) {
  const grantSet = await sets.loadRawSet(sets.setFile(service.dataDir, id)).catch(() => null);
  if (typeof secret.cred.via === 'string') return true; // read once this device knows the member who invited it
  return Boolean(require('./admission').checkCredential(secret.cred, { vaultId: id, adminPublicKey, device: device.publicKey, grantSet }));
}

/**
 * What a key change must be checked against beyond the creator's key: the creator-signed list (an administrator's
 * device may sign one only with a live `administer` grant in it) and the devices no administrator can remove.
 */
function authority(shared) {
  const protect = new Set(shared.roster.list().filter((m) => m.creator).map((m) => m.device));
  for (const admin of shared.permissions?.roles?.admins || []) protect.add(admin);
  return { grantSet: shared.grantSet, protect };
}

module.exports = { purposeCode, load, payload, receive, accept, memberCode, savedAdmissible, authority };
