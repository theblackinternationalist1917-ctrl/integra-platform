'use strict';
/*
 * Groups in a shared vault: named sets of people, each with a chat of its own (groupChat.js) that
 * only the group can read. Two more maps in the index document, so groups travel the way the
 * vault's chat and pins do — relayed by whoever is online, checked by every member, frozen in lockdown.
 *
 *   groups     `<32 hex>`                 { name, people, epoch, since, checks }
 *   groupKeys  `<group>:<epoch>:<to>:<from>`  { box }
 *
 * A person is who an invite link admitted — `creator`, or the link's ticket — so all of one
 * person's devices are in the groups they are in. The creator and administrators make, change and
 * delete groups (each index update is signed by its author, signedState.js), and can read every
 * group: they manage them, and whoever changes a group's people makes its new key.
 *
 * Each group has a key per epoch; `checks[e]` is the signed-off check value of epoch e's key. The
 * key reaches a device only sealed to it, in `groupKeys`. Whoever holds it — the administrator who
 * made it, or any group member's computer — seals it to each device of the group that has none yet
 * (`heal`), so a new device, a new administrator, or a member who was away gets it from whoever is
 * online, with nothing to do. A box opens only to its device and counts only if it matches the
 * check. Taking someone out of a group starts a new epoch with a new key they do not get; what
 * was written before stays readable to those who could read it then.
 */
const crypto = require('node:crypto');
const Y = require('yjs');
const { cleanName } = require('./keys');
const { sealedKeys } = require('./sealedKeys');

const GROUPS = 'groups';
const KEYS = 'groupKeys';
const ID = /^[0-9a-f]{32}$/;
const PERSON = /^(creator|[0-9a-f]{64})$/;
const MAX_GROUPS = 12;
const MAX_PEOPLE = 500;
const MAX_EPOCHS = 64;
const MAX_NAME = 40;
const MAX_BOXES = 20000;
const boxes = sealedKeys(KEYS, 'integra/groupkey/v1', { maxBoxes: MAX_BOXES });

const plainMap = (v) => v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Y.AbstractType);
const exact = (v, fields) => plainMap(v) && Object.keys(v).length === fields.length && fields.every((f) => Object.hasOwn(v, f));
const entries = (doc, root) => (doc.share.has(root) ? [...doc.getMap(root).entries()] : []);
const cleanGroupName = (value) => cleanName(value, MAX_NAME);

const keyCheck = boxes.check;

function wellFormed(raw) {
  return plainMap(raw) && exact(Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'home')), ['name', 'people', 'epoch', 'since', 'checks'])
    && (raw.home === undefined || (exact(raw.home, ['version', 'parent', 'archived', 'overview', 'revision'])
      && raw.home.version === 1 && (raw.home.parent === null || ID.test(raw.home.parent)) && typeof raw.home.archived === 'boolean'
      && typeof raw.home.overview === 'string' && raw.home.overview.length <= 20000 && Number.isSafeInteger(raw.home.revision) && raw.home.revision >= 0))
    && typeof raw.name === 'string' && raw.name && raw.name === cleanGroupName(raw.name)
    && Array.isArray(raw.people) && raw.people.length <= MAX_PEOPLE && raw.people.every((p) => typeof p === 'string' && PERSON.test(p))
    && JSON.stringify(raw.people) === JSON.stringify([...new Set(raw.people)].sort())
    && Number.isSafeInteger(raw.epoch) && raw.epoch >= 0 && raw.epoch < MAX_EPOCHS
    && Number.isSafeInteger(raw.since) && raw.since > 0
    && Array.isArray(raw.checks) && raw.checks.length === raw.epoch + 1 && raw.checks.every((c) => typeof c === 'string' && /^[0-9a-f]{32}$/.test(c));
}

/** Every well-formed group: `[{id, name, people, epoch, since, checks}]`, by name. */
function readGroups(doc) {
  return entries(doc, GROUPS).filter(([id, raw]) => ID.test(id) && wellFormed(raw))
    .map(([id, raw]) => ({ id, ...raw, ...(raw.home ? { home: { ...raw.home } } : {}), people: [...raw.people], checks: [...raw.checks] }))
    .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
}

/** Which person a members-list row is: `creator`, or the ticket of the link they joined with. */
const personOf = (member) => (member.creator ? 'creator' : member.ticket || member.invite || null);

/**
 * The devices that may read a group: its people's devices, and every administrator's. `members`
 * are roster rows (`{device, creator, ticket}`), admitted and not removed; `isAdmin(device)`.
 */
function recipients(group, members, isAdmin) {
  const people = new Set(group.people);
  return members.filter((m) => people.has(personOf(m)) || isAdmin(m.device)).map((m) => m.device);
}

// --- what arrives ---------------------------------------------------------------------------------

/**
 * Bounds a staged index's groups and their keys. Groups change only by an administrator's hand;
 * a box is added only by the device it names as giver, and never changed. Boxes go only with
 * their group (an administrator deleting it, or anyone clearing one left from a deleted group).
 * Nothing changes in lockdown. Twice a writer's limits are taken, as with the chat (chat.js), so
 * two members writing at once to a full list still take each other's changes.
 */
function validateGroups(before, after, { author, isAdmin = false, locked = false, historical = false } = {}) {
  const was = new Map(entries(before, GROUPS)), is = new Map(entries(after, GROUPS));
  if (is.size > 2 * MAX_GROUPS) throw new Error('A shared vault can have at most 12 groups');
  for (const [id, raw] of is) if (!ID.test(id) || !wellFormed(raw)) throw new Error('Invalid shared group');
  validateHierarchy(is);
  for (const [id, old] of was) {
    const next = is.get(id);
    if (old.home && next && !next.home) throw new Error('Group home metadata cannot be removed');
    if (next?.home && JSON.stringify(old) !== JSON.stringify(next) && next.home.revision !== (old.home?.revision ?? -1) + 1) throw new Error('Group revision changed');
  }
  const changed = [...is].some(([id, v]) => JSON.stringify(was.get(id)) !== JSON.stringify(v)) || [...was.keys()].some((id) => !is.has(id));
  if (changed && locked && !historical) throw new Error('The shared vault is locked');
  if (changed && !isAdmin && !historical) throw new Error('Only the creator or an administrator can change groups');

  boxes.validate(before, after, { author, locked, historical,
    mayRemove: (scope) => isAdmin || !is.has(scope) || 'Only the creator or an administrator can take a group key away' });
}

// --- keys -------------------------------------------------------------------------------------------

/** This device's key for a group's epoch, when a box it can open matches the check; else null. */
const openKey = (doc, group, epoch, device) => boxes.open(doc, group.id, epoch, group.checks[epoch], device);
const giveKey = boxes.give;

/**
 * Hands each group's current key to every device that should have it and has none, from this
 * device's own copy. Boxes left from deleted groups (handed on while the group was being deleted)
 * are cleared only when the list is nearly full: one can also arrive just ahead of its group.
 * Returns how many it wrote; writes nothing when there is nothing to do, so it is safe to call on
 * every index change.
 */
function heal(doc, { device, members, isAdmin }) {
  const groups = readGroups(doc), me = device.publicKey.toString('hex');
  const live = new Set(groups.map((g) => g.id));
  const full = entries(doc, KEYS).length > MAX_BOXES - 500;
  const orphans = full ? entries(doc, KEYS).map(([k]) => k).filter((k) => !live.has(k.slice(0, 32))) : [];
  const work = [];
  for (const group of groups) {
    const missing = boxes.missing(doc, group.id, group.epoch, recipients(group, members, isAdmin));
    if (!missing.length) continue;
    const key = openKey(doc, group, group.epoch, device);
    if (key) work.push([group, key, missing]);
  }
  if (!work.length && !orphans.length) return 0;
  let given = 0;
  doc.transact(() => {
    for (const k of orphans) doc.getMap(KEYS).delete(k);
    for (const [group, key, missing] of work) given += giveKey(doc, group.id, group.epoch, key, missing, me);
  }, 'local');
  return given + orphans.length;
}

// --- an administrator's changes ---------------------------------------------------------------------

/**
 * Makes a group, or changes one's name and people. Taking a person out starts a new epoch with a
 * new key, sealed here to everyone who stays; adding people keeps the key, which this computer
 * hands to them if it holds it (otherwise a member's computer does, `heal`). Returns the group's id.
 */
function writeGroup(doc, { id = null, name, people, device, members, isAdmin, home, now = Date.now() }) {
  const clean = cleanGroupName(name);
  if (!clean) throw new Error('Give the group a name');
  if (!Array.isArray(people) || people.length > MAX_PEOPLE || !people.every((p) => typeof p === 'string' && PERSON.test(p))) throw new Error('Choose the group’s people');
  const sorted = [...new Set(people)].sort();
  const groups = readGroups(doc), old = id ? groups.find((g) => g.id === id) : null;
  if (id && !old) throw new Error('That group no longer exists');
  if (!old && groups.length >= MAX_GROUPS) throw new Error(`A shared vault can have at most ${MAX_GROUPS} groups`);
  const groupId = old?.id || crypto.randomBytes(16).toString('hex');
  const dropped = old ? old.people.some((p) => !sorted.includes(p)) : false;
  let key = old && !dropped ? openKey(doc, old, old.epoch, device) : null, next;
  if (!old || dropped) {
    if (old && old.epoch + 1 >= MAX_EPOCHS) throw new Error('This group has changed its people too often — make a new group instead');
    key = crypto.randomBytes(32);
    next = { name: clean, people: sorted, epoch: old ? old.epoch + 1 : 0, since: now, checks: [...(old?.checks || []), keyCheck(key)] };
  } else {
    next = { ...old, name: clean, people: sorted };
    delete next.id;
  }
  if (home || old?.home) next.home = { ...(home || old.home), revision: (old?.home?.revision ?? -1) + 1 };
  const me = device.publicKey.toString('hex');
  doc.transact(() => {
    doc.getMap(GROUPS).set(groupId, next);
    // This computer keeps a box too, whatever its list says, so it can hand the key on later (heal).
    if (key) giveKey(doc, groupId, next.epoch, key, [...new Set([me, ...recipients({ ...next, id: groupId }, members, isAdmin)])], me);
  }, 'local');
  return groupId;
}

// Validate relationships on the complete staged index, including replicated edits.
function validateHierarchy(map) {
  for (const [id, g] of map) if (g.home?.parent) {
    const parent = map.get(g.home.parent);
    if (!parent || g.home.parent === id || parent.home?.parent) throw new Error('Subgroups require a top-level parent');
    if (g.people.some(p => !parent.people.includes(p))) throw new Error('Subgroup members must belong to the parent group');
    if (parent.home?.archived && !g.home.archived) throw new Error('An archived group cannot have active subgroups');
  }
}
function saveGroup(doc, options) {
  const before = options.id && readGroups(doc).find(g => g.id === options.id);
  if (options.expectedRevision !== undefined && options.expectedRevision !== (before?.home?.revision ?? -1)) throw new Error('Group changed; reload before editing');
  const staged = new Y.Doc();
  try {
    Y.applyUpdate(staged, Y.encodeStateAsUpdate(doc));
    const id = writeGroup(staged, options), parent = staged.getMap(GROUPS).get(id);
    for (const child of readGroups(staged).filter(g => g.home?.parent === id)) {
      const people = child.people.filter(p => parent.people.includes(p));
      if (people.length !== child.people.length || parent.home?.archived && !child.home.archived)
        writeGroup(staged, { ...options, id: child.id, name: child.name, people, home: { ...child.home, archived: child.home.archived || !!parent.home?.archived } });
    }
    validateGroups(doc, staged, { author: options.device.publicKey.toString('hex'), isAdmin: true });
    const update = Y.encodeStateAsUpdate(staged, Y.encodeStateVector(doc));
    doc.transact(() => Y.applyUpdate(doc, update), 'local');
    return id;
  } finally { staged.destroy(); }
}

/** Deletes a group, its keys and (through `alsoDelete`, groupChat.js) its messages, in one change. */
function deleteGroup(doc, id, alsoDelete = () => {}) {
  if (!ID.test(id) || !doc.share.has(GROUPS) || !doc.getMap(GROUPS).has(id)) throw new Error('That group no longer exists');
  if (readGroups(doc).some(g => g.home?.parent === id)) throw new Error('Archive this group to retain its subgroups and history');
  doc.transact(() => {
    doc.getMap(GROUPS).delete(id);
    for (const [k] of entries(doc, KEYS)) if (k.startsWith(`${id}:`)) doc.getMap(KEYS).delete(k);
    alsoDelete(doc, id);
  }, 'local');
}

/** Groups and their keys into a fresh index (a permission checkpoint), so a policy change keeps them. */
function copyGroups(from, to) {
  for (const [id, raw] of entries(from, GROUPS)) if (ID.test(id) && wellFormed(raw)) to.getMap(GROUPS).set(id, { ...raw, ...(raw.home ? { home: { ...raw.home } } : {}), people: [...raw.people], checks: [...raw.checks] });
  boxes.copy(from, to);
}

module.exports = { GROUPS, KEYS, MAX_GROUPS, readGroups, personOf, recipients, validateGroups, openKey, heal, saveGroup, deleteGroup, copyGroups, keyCheck, cleanGroupName };
