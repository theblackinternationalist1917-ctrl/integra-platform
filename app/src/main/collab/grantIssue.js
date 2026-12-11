'use strict';
/*
 * Giving a member a power, and taking it back (the creator's device; the holder's device agrees).
 *
 *   creator   offers       "may mint invites / may remove members", for a time and a device limit
 *   holder    signs        the grant (grants.js) with its own device key — its consent, bound to the vault
 *   creator   ratifies     it by signing the next numbered list (grantSet.js) with the grant in it
 *
 * Taking a power back is the creator signing the next list without it: nobody has to agree, and a holder
 * who is offline learns of it when it next connects. The `administer` power lets a member's device sign
 * the vault's key changes (members.js), so it can remove people while the creator is away; it can never
 * remove the creator or another administrator, and it cannot hand out powers — only the creator's key
 * signs the list.
 */
const grants = require('./grants');
const sets = require('./grantSet');

const KINDS = new Set(['invite', 'administer']);
const OFFER_MS = 10 * 60 * 1000;
const DAY = 86400;
const hex = (key) => key.toString('hex');
const now = () => Math.floor(Date.now() / 1000);

function pending(shared) { return (shared.grantOffers ||= new Map()); }

/** The creator offers `kind` to `device`; resolves once the holder's signed grant is in a published list. */
async function offer(shared, device, kind, { limit = 8, days = 365 } = {}) {
  if (!shared.adminSecretKey) throw new Error('Only the vault’s creator can give a member a power');
  if (!KINDS.has(kind) || !/^[0-9a-f]{64}$/.test(device)) throw new Error('Choose a member device and a power');
  const member = shared.roster.entry(device);
  if (!member || member.creator || shared.roster.isRevoked(device, member.ticket)) throw new Error('Choose another member of this vault');
  if (kind === 'administer' && !shared.permissions?.isAdmin(device)) throw new Error('Appoint this device as an administrator first');
  const generation = (shared.grantSet?.generation || 0) + 1;
  const fields = { kind, limit, notAfter: now() + days * DAY, generation };
  grants.validFields(fields);
  return new Promise((resolve, reject) => {
    const key = `${device}:${kind}`;
    const timer = setTimeout(() => { pending(shared).delete(key); reject(new Error('That member’s device did not answer. Try again when it is online.')); }, OFFER_MS);
    timer.unref?.();
    pending(shared).set(key, { fields, done: (value) => { clearTimeout(timer); resolve(value); }, fail: (error) => { clearTimeout(timer); reject(error); } });
    sendOffers(shared, device);
  });
}

/** Offer again to a device that has just connected: an offer outlives a dropped connection. */
function sendOffers(shared, only = null) {
  for (const [key, entry] of pending(shared)) {
    const [device, kind] = key.split(':');
    if (only && device !== only) continue;
    const peer = [...shared.peers].find((p) => p.authed && p.device === device && p.grantsVersion === 1);
    if (peer) peer.sendGrant('GRANT', { op: 'offer', ...entry.fields, kind }, Buffer.alloc(0));
  }
}

/** Holder side: the creator's offer, accepted by signing with this device's own key. */
function onOffer(shared, peer, header) {
  if (!shared.roster.entry(peer.device)?.creator) throw new Error('Only the vault’s creator can offer a power');
  if (!KINDS.has(header.kind)) throw new Error('Unknown power');
  const fields = { kind: header.kind, limit: header.limit, notAfter: header.notAfter, generation: header.generation };
  const grant = grants.sign(shared.id, hex(shared.device.publicKey), fields, shared.device.secretKey);
  peer.sendGrant('GRANT', { op: 'signed' }, Buffer.from(JSON.stringify(grant)));
  shared.emit('powers', { kind: header.kind });
}

/** Creator side: a holder's signed grant, kept in the next numbered list. */
async function onSigned(shared, peer, payload) {
  if (!shared.adminSecretKey) return;
  let raw; try { raw = JSON.parse(Buffer.from(payload).toString('utf8')); } catch { throw new Error('Invalid invite grant'); }
  const grant = grants.verify(raw, { vaultId: shared.id, publicKey: peer.remoteKey });
  const entry = pending(shared).get(`${peer.device}:${grant?.kind}`);
  if (!grant || !entry || grant.device !== peer.device || grant.generation !== entry.fields.generation || grant.kind !== entry.fields.kind
    || grant.limit !== entry.fields.limit || grant.notAfter !== entry.fields.notAfter) return;
  pending(shared).delete(`${peer.device}:${grant.kind}`);
  try { entry.done(await publish(shared, (rows) => [...rows.filter((r) => !(r.device === grant.device && r.kind === grant.kind)), raw])); } catch (error) { entry.fail(error); }
}

/** The creator signs the next list: `change` receives the verified grants now in force and returns the new ones. */
async function publish(shared, change) {
  require('./handover').assertIdle(shared);
  const current = shared.grantSet ? sets.verifySet(shared.grantSet, { vaultId: shared.id, publicKey: shared.adminPublicKey }) : null;
  const generation = (current?.generation || 0) + 1;
  const next = sets.signSet(shared.id, generation, change(current?.grants || []), shared.adminSecretKey);
  await require('./grantAccept').accept(shared, next);
  return { generation, grants: next.grants.map((g) => ({ device: g.device, kind: g.kind })) };
}

/** Take a power back: the next list without it. Needs no answer from the holder. */
async function revoke(shared, device, kind) {
  if (!shared.adminSecretKey) throw new Error('Only the vault’s creator can take a power back');
  for (const [key, entry] of pending(shared)) if (key === `${device}:${kind}`) { pending(shared).delete(key); entry.fail(new Error('Cancelled')); }
  return publish(shared, (rows) => rows.filter((r) => !(r.device === device && r.kind === kind)));
}

/** Frames a peer sent about powers. `GRANT` is spoken only between admitted, authenticated members. */
function onGrant(shared, peer, header, payload) {
  if (!peer.authed) throw new Error('Spoke before proving the vault key');
  if (header.op === 'offer') return onOffer(shared, peer, header);
  if (header.op === 'signed') return onSigned(shared, peer, payload);
  throw new Error('Unknown power message');
}

/** What each device holds now, from the verified list: `{ device, kind, notAfter }`. */
function held(shared) {
  const set = shared.grantSet ? sets.verifySet(shared.grantSet, { vaultId: shared.id, publicKey: shared.adminPublicKey }) : null;
  return sets.rosterGrants(set).filter((g) => !g.expired).map(({ device, kind, notAfter }) => ({ device, kind, notAfter }));
}

/** Whether `device` holds a live `kind` grant: the creator's key is the authority, not the holder's word. */
function has(shared, device, kind) { return held(shared).some((g) => g.device === device && g.kind === kind); }

module.exports = { offer, revoke, sendOffers, onGrant, held, has, KINDS };
