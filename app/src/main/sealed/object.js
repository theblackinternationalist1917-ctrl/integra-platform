'use strict';
/*
 * One stored object: the encrypted bytes of one version of one file (docs/ENCRYPTED_VAULT_FORMAT.md §3).
 *
 *   "IOB1" ‖ key tag (8) ‖ header length (u32 BE) ‖ sealed header ‖ zero padding to 2048 ‖ chunks
 *
 * The header is sealed under the keyring key (the vault's base key, or an area key) and holds the
 * path, size, hash and the object's own data key. The content is cut into 64 KiB chunks, each
 * sealed under the data key with a nonce of `noncePrefix ‖ chunk index` and associated data of
 * `object id ‖ chunk index ‖ final flag`, so a chunk cannot be moved, repeated, dropped or cut
 * short unnoticed, and a read of any byte range decrypts only the chunks it touches.
 *
 * Objects are written once, to a temporary file that is flushed and then renamed into place, and
 * never changed afterwards.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const nodeCrypto = require('node:crypto');
const { random, seal, open, sealChunk, openChunk, keyTag, sealError, TAG_BYTES } = require('./crypto');

const MAGIC = Buffer.from('IOB1');
const REGION = 2048;
const CHUNK = 65536;
const ID_HEX = /^[0-9a-f]{32}$/;
const PATH_BYTES = 1000;

const idBytes = (id) => Buffer.from(id, 'hex');
const headerAd = (id) => Buffer.concat([Buffer.from('IOB1/header'), idBytes(id)]);

function index8(n) { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; }
const chunkNonce = (prefix, i) => Buffer.concat([prefix, index8(i)]);
const chunkAd = (id, i, final) => Buffer.concat([idBytes(id), index8(i), Buffer.from([final ? 1 : 0])]);
const chunkCount = (size) => Math.max(1, Math.ceil(size / CHUNK));
const expectedLength = (size) => REGION + size + chunkCount(size) * TAG_BYTES;

/** `<dir>/objects/<2 hex>/<id>.iob` */
const objectPath = (root, id) => path.join(root, 'objects', id.slice(0, 2), `${id}.iob`);
const newObjectId = () => random(16).toString('hex');

async function* pieces(source) {
  if (Buffer.isBuffer(source)) yield source;
  else if (typeof source === 'string') yield Buffer.from(source, 'utf8');
  else for await (const piece of source) yield Buffer.isBuffer(piece) ? piece : Buffer.from(piece);
}

async function syncDir(dir) {
  try { const handle = await fs.open(dir, 'r'); try { await handle.sync(); } finally { await handle.close(); } } catch { /* not every platform can */ }
}

/**
 * Seal `source` (a Buffer, a string or an async iterable of Buffers) as a new object under `root`.
 * `key` is the keyring key; `keyring` names it in the header ('base' or an area id).
 * Returns the header (without the data key).
 */
async function writeObject(root, { key, keyring = 'base', path: logical, kind = 'file', mtime = Date.now(), source, objectId = newObjectId() }) {
  if (!ID_HEX.test(objectId)) throw sealError('bad-id', 'Bad object id');
  if (Buffer.byteLength(logical) > PATH_BYTES) throw sealError('path', 'Path too long');
  const final = objectPath(root, objectId);
  await fs.mkdir(path.dirname(final), { recursive: true });
  const temp = `${final}.tmp-${random(6).toString('hex')}`;
  const dek = random(32);
  const noncePrefix = random(16);
  const sha = nodeCrypto.createHash('sha256');
  let size = 0;
  let index = 0;
  let pending = Buffer.alloc(0);
  const handle = await fs.open(temp, 'wx', 0o600);
  try {
    await handle.write(Buffer.alloc(REGION), 0, REGION, 0);
    let position = REGION;
    const emit = async (plain, last) => {
      const cipher = sealChunk(dek, chunkNonce(noncePrefix, index), plain, chunkAd(objectId, index, last));
      await handle.write(cipher, 0, cipher.length, position);
      position += cipher.length;
      index += 1;
    };
    for await (const piece of pieces(source)) {
      sha.update(piece); size += piece.length;
      pending = pending.length ? Buffer.concat([pending, piece]) : piece;
      while (pending.length > CHUNK) { await emit(pending.subarray(0, CHUNK), false); pending = pending.subarray(CHUNK); }
    }
    await emit(pending, true);
    const header = { objectId, keyring, dek: dek.toString('hex'), noncePrefix: noncePrefix.toString('hex'), chunkSize: CHUNK, size, sha256: sha.digest('hex'), path: logical, kind, mtime };
    const sealed = seal(key, Buffer.from(JSON.stringify(header)), headerAd(objectId));
    if (sealed.length > REGION - 16) throw sealError('path', 'Header too large');
    const prefix = Buffer.alloc(REGION);
    MAGIC.copy(prefix, 0); keyTag(key).copy(prefix, 4); prefix.writeUInt32BE(sealed.length, 12); sealed.copy(prefix, 16);
    await handle.write(prefix, 0, REGION, 0);
    await handle.sync();
    await handle.close();
    await fs.rename(temp, final); // ids are random; the sealed store reuses an id on purpose, to replace
    await syncDir(path.dirname(final));
    const { dek: _dek, noncePrefix: _np, ...visible } = header;
    return visible;
  } catch (error) {
    await handle.close().catch(() => {});
    await fs.rm(temp, { force: true });
    throw error;
  }
}

/**
 * Open an object's header. `keys` is a list of `{ id, key }`; the one whose tag matches is used.
 * Throws `incomplete` for a file that is shorter than its header says (a partial copy still
 * arriving through a cloud folder), `auth` for a wrong key or a damaged header.
 */
async function openObject(file, keys) {
  const id = path.basename(file, '.iob');
  if (!ID_HEX.test(id)) throw sealError('bad-id', 'Not an object file');
  const handle = await fs.open(file, 'r');
  try {
    const { size: fileSize } = await handle.stat();
    if (fileSize < REGION) throw sealError('incomplete', 'Object is still being copied');
    const prefix = Buffer.alloc(REGION);
    await handle.read(prefix, 0, REGION, 0);
    if (!prefix.subarray(0, 4).equals(MAGIC)) throw sealError('format', 'Not an Integra object');
    const length = prefix.readUInt32BE(12);
    if (length > REGION - 16) throw sealError('format', 'Bad header length');
    const tag = prefix.subarray(4, 12);
    const candidates = keys.filter((k) => keyTag(k.key).equals(tag));
    if (!candidates.length) throw sealError('no-key', 'No key for this object');
    let header = null;
    for (const candidate of candidates) {
      try { header = JSON.parse(open(candidate.key, prefix.subarray(16, 16 + length), headerAd(id)).toString('utf8')); break; } catch { /* next */ }
    }
    if (!header || header.objectId !== id) throw sealError('auth', 'Object header could not be opened');
    if (fileSize < expectedLength(header.size)) throw sealError('incomplete', 'Object is still being copied');
    if (fileSize > expectedLength(header.size)) throw sealError('format', 'Object has extra bytes');
    return { file, header, dek: Buffer.from(header.dek, 'hex'), noncePrefix: Buffer.from(header.noncePrefix, 'hex') };
  } finally { await handle.close(); }
}

/** Plaintext bytes `[start, end)` of an opened object, decrypting only the chunks they touch. */
async function readRange(object, start = 0, end = object.header.size) {
  const { header } = object;
  start = Math.max(0, start); end = Math.min(header.size, end);
  if (end <= start) return Buffer.alloc(0);
  const total = chunkCount(header.size);
  const first = Math.floor(start / CHUNK);
  const last = Math.floor((end - 1) / CHUNK);
  const handle = await fs.open(object.file, 'r');
  try {
    const out = [];
    for (let i = first; i <= last; i += 1) {
      const plainLength = i === total - 1 ? header.size - i * CHUNK : CHUNK;
      const cipher = Buffer.alloc(plainLength + TAG_BYTES);
      await handle.read(cipher, 0, cipher.length, REGION + i * (CHUNK + TAG_BYTES));
      const plain = openChunk(object.dek, chunkNonce(object.noncePrefix, i), cipher, chunkAd(header.objectId, i, i === total - 1));
      out.push(plain.subarray(Math.max(0, start - i * CHUNK), Math.min(plain.length, end - i * CHUNK)));
    }
    return Buffer.concat(out);
  } finally { await handle.close(); }
}

/** The whole content, checked against the hash in the header. For files that fit in memory. */
async function readAll(object) {
  const data = await readRange(object);
  if (nodeCrypto.createHash('sha256').update(data).digest('hex') !== object.header.sha256) throw sealError('auth', 'Object content does not match its hash');
  return data;
}

/** The content as an async iterable of buffers, one chunk (or less) at a time, hash-checked at the end. */
async function* readStream(object, start = 0, end = object.header.size) {
  const whole = start === 0 && end >= object.header.size;
  const sha = whole ? nodeCrypto.createHash('sha256') : null;
  for (let at = start; at < Math.min(end, object.header.size); at += CHUNK) {
    const piece = await readRange(object, at, Math.min(at + CHUNK, end));
    if (sha) sha.update(piece);
    yield piece;
  }
  if (sha && sha.digest('hex') !== object.header.sha256) throw sealError('auth', 'Object content does not match its hash');
}

module.exports = { MAGIC, REGION, CHUNK, objectPath, newObjectId, writeObject, openObject, readRange, readAll, readStream, syncDir };
