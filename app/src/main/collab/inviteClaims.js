'use strict';
/*
 * Group invite codes (plan 03 §5.5): a code that admits one person to the vault *and* into named groups.
 *
 * The groups ride in the code, signed by the inviting device (keys.js encodePurposeInvite). Joining only admits the
 * device; being put in the groups is an administrator's act (groups change only by their hand), so the newcomer
 * posts a claim in the index and the first administrator's computer that is online and checks it does the rest:
 *
 *   claims   `<ticket, 64 hex>`   { groups: [<32 hex>…], via: <inviting device>, sig }
 *
 * A claim is written once, by a device of the person the ticket admitted, and only if `via` really signed those groups
 * for that ticket. It counts only while `via` is still an administrator (or, with member invites, still a member of the named groups) (checked when it is applied, not when it is
 * made), so a code made by someone who was never a manager changes no group. When the vault lets every member invite, a member's
 * claim counts too, but only for groups that member is in when it is applied. An administrator clears a claim once it
 * is applied; nobody changes one.
 */
const sodium = require('sodium-native');
const Y = require('yjs');
const keys = require('./keys');
const { grantedTicket } = require('./admission');
const groups = require('./groups');

const ROOT = 'claims';
const TICKET = /^[0-9a-f]{64}$/;
const GROUP = /^[0-9a-f]{32}$/;
const SIG = /^[0-9a-f]{128}$/;
const MAX_CLAIMS = 2000;
const LABEL = 'integra/invite-groups/v1';

const entries = (doc) => (doc.share.has(ROOT) ? [...doc.getMap(ROOT).entries()] : []);
const wellFormed = (raw) => raw && typeof raw === 'object' && !Array.isArray(raw) && !(raw instanceof Y.AbstractType)
  && Object.keys(raw).length === 3 && Array.isArray(raw.groups) && raw.groups.length > 0 && raw.groups.length <= keys.MAX_INVITE_GROUPS
  && raw.groups.every((g) => typeof g === 'string' && GROUP.test(g)) && JSON.stringify(raw.groups) === JSON.stringify([...new Set(raw.groups)].sort())
  && typeof raw.via === 'string' && TICKET.test(raw.via) && typeof raw.sig === 'string' && SIG.test(raw.sig);

/** What the inviting device signs: this vault, this ticket, these groups (sorted, so the order never matters). */
const message = (vaultId, ticketPub, groupIds) => Buffer.concat([Buffer.from(LABEL), Buffer.from(vaultId, 'hex'), Buffer.from(ticketPub, 'hex'),
  ...[...new Set(groupIds)].sort().map((g) => Buffer.from(g, 'hex'))]);

function ticketPubOf(seed) {
  const publicKey = Buffer.alloc(sodium.crypto_sign_PUBLICKEYBYTES), secretKey = Buffer.alloc(sodium.crypto_sign_SECRETKEYBYTES);
  sodium.crypto_sign_seed_keypair(publicKey, secretKey, seed);
  return publicKey.toString('hex');
}

/**
 * The code a member device mints for `purpose`: `{ direct, groups }`. A ticket of this device's own, plus its
 * signature over the groups. Plain member invites (keys.encodeDelegatedInvite) remain what they were.
 */
function purposeCode(vaultId, device, { key, epoch, adminPublicKey, name, direct = false, groups: groupIds = [] }) {
  const ids = [...new Set(groupIds)].sort();
  const ticket = grantedTicket(vaultId, device);
  const groupSig = ids.length ? keys.sign(message(vaultId, ticketPubOf(ticket.seed), ids), device.secretKey) : null;
  return keys.encodePurposeInvite({ key, epoch, adminPublicKey, ticket, name, via: device.publicKey.toString('hex'), generation: 0,
    flags: direct ? keys.FLAG_DIRECT : 0, groups: ids, groupSig });
}

/** The claim a joined device posts for a decoded code, or null when the code names no groups. */
function claimOf(decoded) {
  if (!decoded.groups?.length) return null;
  const ticket = ticketPubOf(decoded.ticket.seed), value = { groups: [...decoded.groups].sort(), via: decoded.via, sig: decoded.groupSig.toString('hex') };
  return { ticket, value, saved: { ticket, ...value } };
}

const signedBy = (vaultId, ticket, value) => keys.verify(Buffer.from(value.sig, 'hex'), message(vaultId, ticket, value.groups), Buffer.from(value.via, 'hex'));

/** Posts a saved claim `{ticket, groups, via, sig}`. Safe to call again; it writes nothing when it is already there. */
function writeClaim(doc, saved) {
  if (doc.share.has(ROOT) && doc.getMap(ROOT).has(saved.ticket)) return false;
  doc.transact(() => doc.getMap(ROOT).set(saved.ticket, { groups: saved.groups, via: saved.via, sig: saved.sig }), 'local');
  return true;
}

/** Whether `ticket`'s person is in every named group that still exists: nothing left to ask for. */
const satisfied = (doc, saved) => groups.readGroups(doc).filter((g) => saved.groups.includes(g.id)).every((g) => g.people.includes(saved.ticket));

/**
 * Bounds a staged index's claims. A claim is added by one of its person's devices with the inviter's real signature;
 * it is never changed; only an administrator removes one. Nothing is added in lockdown.
 */
function validateClaims(before, after, { vaultId, author, isAdmin = false, locked = false, historical = false, personOf = () => null } = {}) {
  const was = new Map(entries(before)), is = new Map(entries(after));
  if (is.size > 2 * MAX_CLAIMS) throw new Error('This shared vault has too many pending group invitations');
  for (const [ticket, raw] of is) {
    if (!TICKET.test(ticket) || !wellFormed(raw)) throw new Error('Invalid group invitation');
    if (was.has(ticket)) { if (JSON.stringify(was.get(ticket)) !== JSON.stringify(raw)) throw new Error('Group invitations cannot be changed'); continue; }
    if (historical) continue;
    if (locked) throw new Error('The shared vault is locked');
    if (personOf(author) !== ticket) throw new Error('A group invitation is posted by the person it admitted');
    if (!signedBy(vaultId, ticket, raw)) throw new Error('That group invitation is not signed by the member who made it');
  }
  if (!historical && !isAdmin && [...was.keys()].some((t) => !is.has(t))) throw new Error('Only the creator or an administrator clears group invitations');
}

/**
 * Applies every pending claim this computer can: puts the person in each named group (a subgroup's parent first, since a
 * subgroup's people must be in its parent), then clears the claim. Needs `isAdmin(device)` for this device and for `via`.
 * Returns how many claims it finished; a claim it cannot finish stays for the next time.
 */
function applyClaims(doc, { vaultId, device, members, isAdmin, memberInvites = false }) {
  const me = device.publicKey.toString('hex');
  if (!isAdmin(me) || !doc.share.has(ROOT)) return 0;
  let done = 0;
  for (const [ticket, raw] of entries(doc)) {
    if (!TICKET.test(ticket) || !wellFormed(raw)) continue;
    if (!members.some((m) => groups.personOf(m) === ticket)) continue; // not (or no longer) in the vault: leave it
    const inviter = members.find((m) => m.device === raw.via);
    const inGroups = () => raw.groups.every((id) => groups.readGroups(doc).find((g) => g.id === id)?.people.includes(groups.personOf(inviter)));
    const trusted = signedBy(vaultId, ticket, raw) && (isAdmin(raw.via) || (memberInvites && inviter && inGroups()));
    if (trusted) {
      const all = groups.readGroups(doc), byId = new Map(all.map((g) => [g.id, g]));
      const wanted = new Set();
      for (const id of raw.groups) { const g = byId.get(id); if (g) { if (g.home?.parent) wanted.add(g.home.parent); wanted.add(id); } }
      const order = [...wanted].sort((a, b) => Number(Boolean(byId.get(a).home?.parent)) - Number(Boolean(byId.get(b).home?.parent)));
      try {
        for (const id of order) {
          const g = groups.readGroups(doc).find((x) => x.id === id);
          if (g && !g.people.includes(ticket)) groups.saveGroup(doc, { id, name: g.name, people: [...g.people, ticket], device, members, isAdmin });
        }
      } catch { continue; } // a group changed under us: try again on the next change
    }
    doc.transact(() => doc.getMap(ROOT).delete(ticket), 'local');
    done += 1;
  }
  return done;
}

/** Claims into a fresh index (a permission checkpoint). */
function copyClaims(from, to) {
  for (const [ticket, raw] of entries(from)) if (TICKET.test(ticket) && wellFormed(raw)) to.getMap(ROOT).set(ticket, { ...raw, groups: [...raw.groups] });
}

module.exports = { ROOT, purposeCode, claimOf, writeClaim, satisfied, validateClaims, applyClaims, copyClaims, ticketPubOf };
