'use strict';
/*
 * Members' pictures: one more map in a shared vault's index, beside the names in `members`.
 *
 *   faces   `<device hex>`   { face, at, sig }
 *
 * `face` is a small picture (WebP, JPEG or PNG, base64; '' when its member has none), made on the
 * member's own computer — cropped, shrunk and re-encoded there, so what travels is a few kilobytes
 * and carries none of the original file's details, such as where a photo was taken.
 *
 * Each entry is signed by its device, over the vault, the device, its time and the picture, so only
 * a member's own computer can set the picture shown for it, however the entry arrived. A member
 * changes theirs as often as they like: a newer entry replaces the older, and an older one never
 * comes back over a newer. Entries come only from devices the vault admitted, are never removed,
 * and in lockdown do not change.
 */
const { sign, verify } = require('./keys');

const FACES = 'faces';
const DEVICE = /^[0-9a-f]{64}$/;
const SIG = /^[0-9a-f]{128}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const LABEL = 'integra/face/v1';
const MAX_BYTES = 16 * 1024; // the picture itself; the window makes it 128 px square
const ENTRY_BYTES = 24 * 1024;
const FACES_BYTES = 4 * 1024 * 1024;
const ACCEPT_BYTES = 2 * FACES_BYTES; // two members' pictures crossing near the limit (as chat.js)
const MAX_FACES = 10000; // the roster's device limit
const AHEAD_MS = 24 * 60 * 60 * 1000;

const entries = (doc) => (doc.share.has(FACES) ? [...doc.getMap(FACES).entries()] : []);
const body = (vaultId, device, at, face) => Buffer.from(JSON.stringify([LABEL, vaultId, device, at, face]));
const sizeOf = (value) => Buffer.byteLength(JSON.stringify(value) || '');

/** The picture's bytes when `face` is base64 of a WebP, JPEG or PNG within the limit, else null. */
function pictureBytes(face) {
  if (typeof face !== 'string' || face.length > Math.ceil(MAX_BYTES / 3) * 4 || face.length % 4 || !BASE64.test(face)) return null;
  const bytes = Buffer.from(face, 'base64');
  const webp = bytes.length > 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP';
  const jpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return webp || jpeg || png ? bytes : null;
}

/** `face` ('' for none) as `device` (`{publicKey, secretKey}`) signs it for the vault. */
function signFace(vaultId, device, { face, at }) {
  if (face !== '' && !pictureBytes(face)) throw new Error('Choose a PNG, JPEG or WebP picture under 16 KB');
  const hex = device.publicKey.toString('hex');
  return { face, at, sig: sign(body(vaultId, hex, at, face), device.secretKey).toString('hex') };
}

/** `{face, at}` when `raw` is a well-formed entry `device` signed, else null. */
const verified = new WeakMap(); // raw value -> result: an entry is replaced, never changed, so each is checked once
function readFace(vaultId, device, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (verified.has(raw)) return verified.get(raw);
  let out = null;
  if (DEVICE.test(device) && Object.keys(raw).length === 3 && typeof raw.face === 'string' && (raw.face === '' || pictureBytes(raw.face))
    && Number.isSafeInteger(raw.at) && raw.at > 0 && SIG.test(raw.sig)
    && verify(Buffer.from(raw.sig, 'hex'), body(vaultId, device, raw.at, raw.face), Buffer.from(device, 'hex'))) {
    out = { face: raw.face, at: raw.at };
  }
  verified.set(raw, out);
  return out;
}

/** Every device's picture that checks out: device hex -> base64 (devices without one are left out). */
function readFaces(doc, vaultId) {
  const out = new Map();
  for (const [device, raw] of entries(doc)) {
    const entry = readFace(vaultId, device, raw);
    if (entry?.face) out.set(device, entry.face);
  }
  return out;
}

// --- what arrives ---------------------------------------------------------------------------------

/**
 * Bounds a staged index's pictures: a new or replaced entry must be signed by its device, newer than
 * the one it replaces, and from a device the vault admitted (`admitted(device)`; not checked when
 * replaying history, whose devices may since have been removed). None may go, and in lockdown none
 * may change.
 */
function validateFaces(before, after, { vaultId, locked = false, admitted = () => false, historical = false, now = Date.now() } = {}) {
  const was = new Map(entries(before)), is = entries(after);
  if (is.length > MAX_FACES) throw new Error('The shared vault has no room for more pictures');
  let bytes = 0;
  for (const [device, value] of is) {
    const size = sizeOf(value);
    if (!DEVICE.test(device) || size > ENTRY_BYTES) throw new Error('Invalid member picture');
    bytes += size;
    const prior = was.get(device);
    if (prior && JSON.stringify(prior) === JSON.stringify(value)) continue;
    if (locked) throw new Error('The shared vault is locked');
    const entry = readFace(vaultId, device, value);
    if (!entry) throw new Error('Invalid member picture');
    if (entry.at > now + AHEAD_MS) throw new Error('A member picture is dated in the future');
    const old = prior && readFace(vaultId, device, prior);
    if (old && entry.at <= old.at) throw new Error('A member picture cannot be replaced by an older one');
    if (!historical && !admitted(device)) throw new Error('Only members can set a picture');
  }
  if (bytes > ACCEPT_BYTES) throw new Error('The shared vault has no room for more pictures');
  const kept = new Set(is.map(([device]) => device));
  if ([...was.keys()].some((device) => !kept.has(device))) throw new Error('Member pictures cannot be removed');
}

// --- writing --------------------------------------------------------------------------------------

/** This device's picture ('' for none), if it differs from the one the vault has. Returns whether it wrote. */
function writeFace(doc, vaultId, device, face) {
  const hex = device.publicKey.toString('hex'), map = doc.getMap(FACES);
  const prior = readFace(vaultId, hex, map.get(hex));
  if ((prior?.face ?? '') === face) return false;
  const value = signFace(vaultId, device, { face, at: Math.max(Date.now(), (prior?.at || 0) + 1) });
  const bytes = entries(doc).reduce((n, [key, v]) => n + (key === hex ? 0 : sizeOf(v)), sizeOf(value));
  if (bytes > FACES_BYTES) throw new Error('The shared vault has no room for more pictures');
  doc.transact(() => map.set(hex, value), 'local');
  return true;
}

/** Into a permission checkpoint: every entry as it is (each is checked again when read). */
function copyFaces(from, to) {
  for (const [device, value] of entries(from)) {
    if (DEVICE.test(device) && value && typeof value === 'object' && !Array.isArray(value)) to.getMap(FACES).set(device, { ...value });
  }
}

module.exports = { FACES, MAX_BYTES, pictureBytes, signFace, readFace, readFaces, validateFaces, writeFace, copyFaces };
