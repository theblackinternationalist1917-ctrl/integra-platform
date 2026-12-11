'use strict';
// Network libraries travel in their own shared hub, independently of every workspace.
// The original author's signed index update is checked on every peer, including relays.
const Y = require('yjs');
const crypto = require('node:crypto');
const { writeBlock } = require('./writeBlock');
const { parseRef } = require('../networks/libraryStore');
const ROOT = 'network';
const ID = /^[0-9a-f]{32}$/;
const DEVICE = /^[0-9a-f]{64}$/;
const KINDS = ['core', 'vault-template', 'document-template', 'plan', 'curriculum', 'atlas', 'feeds', 'work', 'vault', 'widget', 'skill', 'lora', 'browser-clip'];
const MAX_BYTES = 8 * 1024 * 1024;
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Y.AbstractType)
  && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const text = (v, max) => typeof v === 'string' && v.length <= max;
const revision = v => Number.isSafeInteger(v) && v >= 0;
const entries = doc => doc.share.has(ROOT) ? [...doc.getMap(ROOT)] : [];
const profile = doc => doc?.share?.has(ROOT) ? doc.getMap(ROOT).get('profile') : null;
const changed = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
function validProfile(v) {
  const opt = [
    ...(v?.workspace === true ? ['workspace'] : []),
    ...(Object.hasOwn(v || {}, 'cover') ? ['cover'] : []),
    ...(Object.hasOwn(v || {}, 'scopeKind') ? ['scopeKind'] : []),
    ...(Object.hasOwn(v || {}, 'parentGlobalId') ? ['parentGlobalId'] : []),
  ];
  return exact(v, ['version', 'name', 'about', 'contributors', 'revision', ...opt]) && v.version === 1
    && (v.scopeKind === undefined || v.scopeKind === 'global' || v.scopeKind === 'subnet')
    && (v.parentGlobalId === undefined || v.parentGlobalId === null || text(v.parentGlobalId, 128))
    && (v.cover === undefined || v.cover === '' || text(v.cover, 2 * 1024 * 1024) && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(v.cover))
    && text(v.name, 60) && v.name.trim() && text(v.about, 12000) && revision(v.revision)
    && Array.isArray(v.contributors) && v.contributors.length <= 500
    && v.contributors.every(d => typeof d === 'string' && DEVICE.test(d))
    && new Set(v.contributors).size === v.contributors.length;
}
// A grouped `(?:x{4})*` overflows V8's regex stack near 3.3 MB, below the 5 MB template cap, so check length and alphabet flat.
const base64 = s => s.length % 4 === 0 && /^[A-Za-z0-9+/]*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s);
function validFiles(files) {
  if (!Array.isArray(files) || files.length > 500) return false;
  const seen = new Set();
  return files.every(f => {
    if (!exact(f, ['path', 'base64']) || typeof f.path !== 'string' || f.path.length > 700
      || !require('./paths').cleanFolder(f.path) || f.path.split('/').some(p => /[<>"|?*]/.test(p))
      || !text(f.base64, 8 * 1024 * 1024) || !base64(f.base64)) return false;
    const key = f.path.normalize('NFC').toLowerCase();
    if (seen.has(key) || [...seen].some(p => p.startsWith(key + '/') || key.startsWith(p + '/'))) return false;
    seen.add(key); return true;
  });
}
function validResource(v) {
  const opt = [
    ...(Object.hasOwn(v || {}, 'createdBy') ? ['createdBy'] : []),
    ...(Object.hasOwn(v || {}, 'casManifestHash') ? ['casManifestHash'] : []),
  ];
  if (!exact(v, ['kind', 'title', 'body', 'url', 'latitude', 'longitude', 'files', 'invite', 'revision', 'updatedAt', 'updatedBy', ...opt])
    || (v.createdBy !== undefined && !DEVICE.test(v.createdBy))
    || (v.casManifestHash !== undefined && !DEVICE.test(v.casManifestHash))
    || !KINDS.includes(v.kind) || !text(v.title, 160) || !v.title.trim() || !text(v.body, 100000)
    || !text(v.url, 2000) || (v.url && !/^https?:\/\/[^\s]+$/i.test(v.url)) || !validFiles(v.files)
    || !text(v.invite, 600) || !revision(v.revision) || !Number.isSafeInteger(v.updatedAt) || v.updatedAt <= 0 || !DEVICE.test(v.updatedBy)) return false;
  if (v.latitude !== null || v.longitude !== null) return false;
  if (v.kind === 'vault') { try { require('./keys').decodeInvite(v.invite); } catch { return false; } }
  else if (v.invite) return false;
  return true;
}
function validateNetwork(before, after, { author, isAdmin = false, locked = false, historical = false } = {}) {
  const was = new Map(entries(before)), next = new Map(entries(after));
  if (!was.size && !next.size) return;
  if (next.size > 501 || Buffer.byteLength(JSON.stringify([...next])) > MAX_BYTES) throw new Error('Network library capacity reached (8 MB or 500 resources)');
  const p = next.get('profile'), old = was.get('profile');
  if ((p || old) && !validProfile(p)) throw new Error('Invalid network profile');
  const profileChanged = changed(old, p);
  if (profileChanged && !historical && (!isAdmin || locked)) throw new Error('Only an administrator can change network settings');
  if (profileChanged && !historical && p.revision !== (old?.revision ?? -1) + 1) throw new Error('Network settings changed; reload before saving');
  const canEdit = isAdmin || old?.contributors.includes(author);
  for (const key of new Set([...was.keys(), ...next.keys()])) {
    if (key === 'profile') continue;
    const v = next.get(key), previous = was.get(key);
    if (!ID.test(key) || (v && !validResource(v))) throw new Error('Invalid network resource');
    if (!changed(previous, v)) continue;
    const owner = previous?.createdBy || previous?.updatedBy;
    const ownResource = (v?.kind || previous?.kind) !== 'vault' && (previous ? owner === author : v?.updatedBy === author);
    if (!historical && (locked || (!canEdit && !ownResource))) throw new Error('Only the owner, administrators and selected contributors can edit this resource');
    if (v && !historical && v.createdBy !== undefined && v.createdBy !== (owner || author)) throw new Error('Resource ownership cannot be changed');
    if (previous?.createdBy && v && !historical && v.createdBy !== previous.createdBy) throw new Error('Resource ownership cannot be changed');
    if (v && !historical && (v.updatedBy !== author || v.revision !== (previous?.revision ?? -1) + 1 || (previous && v.kind !== previous.kind))) throw new Error('Network resource changed; reload before saving');
  }
}
// A template on demand lists its own totals; its one small reference file is not what anyone means by its size.
const templateOf = v => { const ref = parseRef(v); return ref ? { template: { files: ref.files, bytes: ref.bytes } } : {}; };
function state(shared) {
  const p = profile(shared.docs.index);
  const device = shared.device.publicKey.toString('hex');
  return { profile: p || null, resources: entries(shared.docs.index).filter(([id]) => id !== 'profile').map(([id, { invite: _invite, ...v }]) => ({ id, ...v, preview: ['work', 'document-template'].includes(v.kind) && /\.(md|txt|markdown)$/i.test(v.files[0]?.path || '') ? Buffer.from(v.files[0].base64, 'base64').toString('utf8').slice(0, 100000) : '', files: v.files.map(f => ({ path: f.path, bytes: Buffer.byteLength(f.base64, 'base64') })), ...templateOf(v) })),
    device, canManage: shared.permissions.isAdmin(), creator: shared.permissions.isCreator,
    canEdit: shared.permissions.isAdmin() || !!p?.contributors.includes(device) };
}
async function mutate(shared, edit) {
  const why = writeBlock(shared, 'This shared vault is locked, so its network library is read only');
  if (why) throw new Error(why);
  const staged = new Y.Doc();
  try {
    Y.applyUpdate(staged, Y.encodeStateAsUpdate(shared.docs.index));
    const vector = Y.encodeStateVector(staged);
    edit(staged.getMap(ROOT));
    const update = Y.encodeStateAsUpdate(staged, vector);
    validateNetwork(shared.docs.index, staged, { author: shared.device.publicKey.toString('hex'), isAdmin: shared.permissions.isAdmin() });
    await shared.applyLocal('index', update, 'network');
  } finally { staged.destroy(); }
}
async function saveResource(shared, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Choose a resource');
  const id = input.id || crypto.randomBytes(16).toString('hex');
  if (!ID.test(id)) throw new Error('Invalid resource');
  await mutate(shared, map => {
    const old = map.get(id);
    if ((old?.revision ?? -1) !== input.revision) throw new Error('This resource changed; reload before saving');
    map.set(id, { kind: input.kind, title: input.title, body: input.body || '', url: input.url || '',
      latitude: null, longitude: null,
      files: input.files ?? old?.files ?? [], invite: input.invite ?? old?.invite ?? '', revision: input.revision + 1,
      createdBy: old?.createdBy || old?.updatedBy || shared.device.publicKey.toString('hex'),
      updatedAt: Date.now(), updatedBy: shared.device.publicKey.toString('hex') });
  });
  return id;
}
function copyNetwork(from, to) {
  for (const [key, value] of entries(from)) to.getMap(ROOT).set(key, JSON.parse(JSON.stringify(value)));
}
function canWrite(shared, author) {
  const p = profile(shared.docs?.index);
  if (!p || p.workspace) return true;
  const device = arguments.length > 1 ? author : shared.device?.publicKey?.toString('hex');
  return typeof device === 'string' && (shared.permissions.isAdmin(device) || p.contributors.includes(device));
}
module.exports = { copyNetwork, canWrite, ROOT, ID, KINDS, MAX_BYTES, profile, validProfile, validResource, validFiles, validateNetwork, state, mutate, saveResource };
