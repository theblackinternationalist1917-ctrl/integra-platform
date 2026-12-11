'use strict';
/*
 * Folder access (plan 03 §5.4). It lives in the signed permissions policy (permissions.js), next to the roles, so
 * every member checks every change against its signer. It is not a Yjs map: it is plain, canonical data, present
 * in a policy only when used, so a policy signed before it existed hashes as before.
 *
 *   area  { id, folder, name, read, write, strict, epoch, checks }
 *     `folder` is the cleaned folder path (everything inside is covered; areas never nest). `read` and `write` list
 *     who: `group:<32 hex>`, `person:<creator|64 hex>`, or one of the two built-in sets `set:administrator` (the vault's
 *     administrators) and `set:member` (everyone admitted). Writers read too. The creator is always a
 *     writer, so the vault can always be managed and recovered; administrators are too, unless `strict`.
 *     `epoch`/`checks`: the area's key has one check value per epoch, as a group's does (groups.js).
 *
 * The keys themselves (`areaKeys`, sealed per device) are in the index (areaKeys below); who holds them is what
 * makes access cryptographic.
 */
const crypto = require('node:crypto');
const { cleanName } = require('./keys');
const { cleanFolder } = require('./paths');
const { sealedKeys } = require('./sealedKeys');
const { personOf, readGroups } = require('./groups');

const ID = /^[0-9a-f]{32}$/;
const PERSON = /^(creator|[0-9a-f]{64})$/;
const BUILTIN = ['administrator', 'member'];
const WHO = /^(group:[0-9a-f]{32}|person:(creator|[0-9a-f]{64})|set:(administrator|member))$/;
const MAX_AREAS = 200, MAX_WHO = 200, MAX_EPOCHS = 64, MAX_NAME = 40;
const AREA_KEYS = 'areaKeys';
/** The Everyone scope (plan 03 §5.4): the whole vault as one scope with its own key, the fallback for paths in no area. */
const EVERYONE_ID = '00000000000000000000000000000000';
const boxes = sealedKeys(AREA_KEYS, 'integra/areakey/v1', { maxBoxes: 60000 });

const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);
const exact = (v, fields) => plain(v) && Object.keys(v).length === fields.length && fields.every((f) => Object.hasOwn(v, f));
const canon = (list) => Array.isArray(list) && JSON.stringify(list) === JSON.stringify([...new Set(list)].sort());
const whoList = (list, re) => canon(list) && list.length <= MAX_WHO && list.every((w) => typeof w === 'string' && re.test(w));
const cleanLabel = (value) => cleanName(value, MAX_NAME);

function areaOk(a) {
  return exact(a, ['id', 'folder', 'name', 'read', 'write', 'strict', 'epoch', 'checks']) && ID.test(a.id)
    && typeof a.folder === 'string' && a.folder && cleanFolder(a.folder) === a.folder
    && typeof a.name === 'string' && a.name === cleanLabel(a.name) && a.name
    && whoList(a.read, WHO) && whoList(a.write, WHO) && typeof a.strict === 'boolean'
    && Number.isSafeInteger(a.epoch) && a.epoch >= 0 && a.epoch < MAX_EPOCHS
    && Array.isArray(a.checks) && a.checks.length === a.epoch + 1 && a.checks.every((c) => typeof c === 'string' && /^[0-9a-f]{32}$/.test(c));
}
/** The policy's `everyone` field: { epoch, checks }, a key check per epoch as an area has. Throws on anything else. */
function readEveryone(e) {
  if (!exact(e, ['epoch', 'checks']) || !Number.isSafeInteger(e.epoch) || e.epoch < 0 || e.epoch >= MAX_EPOCHS
    || !Array.isArray(e.checks) || e.checks.length !== e.epoch + 1 || !e.checks.every((c) => typeof c === 'string' && /^[0-9a-f]{32}$/.test(c))) throw new Error('Invalid vault scope');
  return e;
}
/** The Everyone scope as an area-shaped record (every admitted member reads and writes), or null before the vault has one. */
const everyoneArea = (policy) => (policy?.everyone ? { id: EVERYONE_ID, folder: '', name: 'Everyone', read: ['set:member'], write: ['set:member'], strict: false,
  epoch: policy.everyone.epoch, checks: policy.everyone.checks } : null);
const inside = (a, b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

/** The areas of a policy field, checked: sorted by id, unique folders, none inside another. Throws the reason. */
function readAreas(list) {
  if (!Array.isArray(list) || list.length > MAX_AREAS || !list.every(areaOk)) throw new Error('Invalid folder access');
  if (JSON.stringify(list.map((a) => a.id)) !== JSON.stringify(list.map((a) => a.id).sort()) || new Set(list.map((a) => a.id)).size !== list.length) throw new Error('Invalid folder access');
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    if (inside(list[i].folder, list[j].folder)) throw new Error(`Already inside ${list[j].folder.startsWith(list[i].folder) ? list[i].name : list[j].name}`);
  }
  return list;
}

// --- who may do what ---------------------------------------------------------------------------------------

/**
 * `ctx`: { areas, groups: readGroups(index), admins: Set of person ids that are administrators, everyone: boolean }.
 * The persons a `who` list names, expanded through groups and the two built-in sets.
 */
function personsOf(who, ctx, everyone) {
  const out = new Set();
  const group = (id) => { for (const p of ctx.groups.find((g) => g.id === id)?.people || []) out.add(p); };
  for (const w of who) {
    const [kind, id] = [w.slice(0, w.indexOf(':')), w.slice(w.indexOf(':') + 1)];
    if (kind === 'person') out.add(id);
    else if (kind === 'group') group(id);
    else if (id === 'administrator') for (const p of ctx.admins) out.add(p);
    else for (const p of everyone()) out.add(p);
  }
  return out;
}

/** 'write', 'read' or null: what `person` may do in `area`. The creator always writes; administrators unless `strict`. */
function accessOf(area, person, ctx, everyone = () => []) {
  if (person === 'creator') return 'write';
  if (!area.strict && ctx.admins.has(person)) return 'write';
  if (personsOf(area.write, ctx, everyone).has(person)) return 'write';
  if (personsOf(area.read, ctx, everyone).has(person)) return 'read';
  return null;
}

/** The area covering a path (a file or folder path relative to the vault), or null. */
function areaFor(areas, rel) {
  const p = String(rel).split('\\').join('/');
  return areas.find((a) => p === a.folder || p.startsWith(`${a.folder}/`)) || null;
}

/** The persons of the vault, from roster rows (`{device, creator, ticket}`). */
const everyoneOf = (members) => () => [...new Set(members.map(personOf).filter(Boolean))];
function contextOf(policy, index, members, isAdmin) {
  const admins = new Set(members.filter((m) => isAdmin(m.device)).map(personOf).filter(Boolean));
  return { areas: policy?.areas || [], groups: index ? readGroups(index) : [], admins, everyone: everyoneArea(policy) };
}

/** The devices that may read `area`. */
function readerDevices(area, ctx, members) {
  const every = everyoneOf(members);
  return members.filter((m) => accessOf(area, personOf(m), ctx, every)).map((m) => m.device);
}

// --- changes (an administrator's hand) --------------------------------------------------------------------

/**
 * The area list after saving `edit` ({id?, folder, name, read, write, strict}), with the fresh key when readers were
 * lost (a new epoch) or the area is new. `readersAfter` / `readersBefore`: persons that read it, so a shrink is seen.
 * Returns `{ areas, area, key }`; `key` is a Buffer to seal at once (before the policy is signed), or null.
 */
function saveArea(areas, edit, { ctx, members }) {
  const old = edit.id ? areas.find((a) => a.id === edit.id) : null;
  if (edit.id && !old) throw new Error('That folder access no longer exists');
  const name = cleanLabel(edit.name), folder = cleanFolder(edit.folder);
  if (!name) throw new Error('Name the access'); if (!folder) throw new Error('Choose a folder');
  const clean = (list, re) => [...new Set(list || [])].sort().filter((w) => re.test(w));
  const next = { id: old?.id || crypto.randomBytes(16).toString('hex'), folder, name, read: clean(edit.read, WHO), write: clean(edit.write, WHO),
    strict: Boolean(edit.strict), epoch: old?.epoch ?? 0, checks: [...(old?.checks || [])] };
  const every = everyoneOf(members);
  const readers = (a, c) => new Set(members.filter((m) => accessOf(a, personOf(m), c, every)).map(personOf));
  let key = null;
  const lost = old && [...readers(old, ctx)].some((p) => !readers(next, { ...ctx, areas: [...areas.filter((a) => a.id !== old.id), next] }).has(p));
  if (!old || lost) {
    if (old && old.epoch + 1 >= MAX_EPOCHS) throw new Error('This access has changed too often — make a new one instead');
    key = crypto.randomBytes(32);
    if (old) next.epoch = old.epoch + 1;
    next.checks.push(boxes.check(key));
  }
  const list = [...areas.filter((a) => a.id !== next.id), next].sort((a, b) => (a.id < b.id ? -1 : 1));
  readAreas(list);
  return { areas: list, area: next, key };
}
const removeArea = (areas, id) => { if (!areas.some((a) => a.id === id)) throw new Error('That folder access no longer exists'); return areas.filter((a) => a.id !== id); };

/** A group that an area names cannot be deleted. Returns the reason, or null. */
function groupInUse(groupId, areas) {
  const area = areas.find((a) => [...a.read, ...a.write].includes(`group:${groupId}`));
  return area ? `${area.name} still controls access to ${area.folder}` : null;
}

// --- keys (areaKeys, sealedKeys.js) -----------------------------------------------------------------------

/** The vault scope's next epoch (the first one when the vault has none): `{ everyone, key }`, the key to seal at once. */
function nextEveryone(policy) {
  const old = policy?.everyone || null;
  if (old && old.epoch + 1 >= MAX_EPOCHS) throw new Error('The vault key has changed too often — make a new vault');
  const key = crypto.randomBytes(32);
  return { everyone: { epoch: old ? old.epoch + 1 : 0, checks: [...(old?.checks || []), boxes.check(key)] }, key };
}
const openKey = (doc, area, epoch, device) => boxes.open(doc, area.id, epoch, area.checks[epoch], device);
/** Seals a fresh area key to this computer and every device that may read the area. Inside no transaction of its own. */
function giveKey(doc, area, key, { device, members, ctx }) {
  const me = device.publicKey.toString('hex');
  doc.transact(() => { boxes.give(doc, area.id, area.epoch, key, [...new Set([me, ...readerDevices(area, ctx, members)])], me); }, 'local');
}
/** Hands every area's current key, from this device's copy, to the readers that lack it. Returns how many were written. */
function heal(doc, { device, members, ctx }) {
  const me = device.publicKey.toString('hex'), work = [];
  for (const area of [...ctx.areas, ...(ctx.everyone ? [ctx.everyone] : [])]) {
    const missing = boxes.missing(doc, area.id, area.epoch, readerDevices(area, ctx, members));
    if (!missing.length) continue;
    const key = openKey(doc, area, area.epoch, device);
    if (key) work.push([area, key, missing]);
  }
  if (!work.length) return 0;
  let given = 0;
  doc.transact(() => { for (const [area, key, missing] of work) given += boxes.give(doc, area.id, area.epoch, key, missing, me); }, 'local');
  return given;
}
/**
 * Bounds the staged index's area keys: boxes are never changed; one is added only by its giver, who must be able to
 * read that area (a manager making a brand-new area, not yet in the policy, may give: `known(scope)` false). A box
 * goes only when its area is gone from the policy.
 */
function validateAreaKeys(before, after, { author, locked = false, historical = false, areas = [], members = [], isAdmin = () => false, ctx } = {}) {
  const byId = new Map(areas.map((a) => [a.id, a]));
  if (ctx?.everyone) byId.set(EVERYONE_ID, ctx.everyone);
  const person = (device) => { const m = members.find((x) => x.device === device); return m ? personOf(m) : null; };
  const every = everyoneOf(members);
  const reads = (area, device) => { const p = person(device); return p !== null && accessOf(area, p, ctx, every) !== null; };
  boxes.validate(before, after, { author, locked, historical,
    mayGive: (scope, to, from) => { const a = byId.get(scope); return a ? reads(a, to) && reads(a, from) : isAdmin(from); },
    mayRemove: (scope) => (scope !== EVERYONE_ID && !byId.has(scope)) || 'An area key cannot be taken away while the area exists' });
}
const copyAreaKeys = boxes.copy;
const sharedContext = (shared, policy = shared.permissions) =>
  contextOf(policy, shared.docs.index, shared.roster.list(), (d) => shared.permissions.isAdmin(d));

module.exports = { nextEveryone, EVERYONE_ID, readEveryone, everyoneArea, AREA_KEYS, readAreas, personsOf, accessOf, areaFor, contextOf, sharedContext, readerDevices,
  everyoneOf, saveArea, removeArea, groupInUse, openKey, giveKey, heal, validateAreaKeys, copyAreaKeys, areaOk };
