'use strict';
/*
 * The Integra package container (plan 00 §6): a zip whose first entry is `manifest.json` naming every other entry
 * with its size and sha256, optionally wrapped in the outer seal (seal.js). Written and read as streams, so a
 * vault of many gigabytes never sits in memory.
 *
 * Reading treats the file as hostile: the manifest must come first and be well formed; an entry not in the
 * manifest, a size or hash that does not match, a path that is not clean, a total or entry over its kind's cap, or
 * a reader newer than this build each stop the read. Entry paths are handed to the caller only after cleaning;
 * where they land on disk is the caller's choice, never the package's.
 */
const fs = require('node:fs');
const crypto = require('node:crypto');
const { Zip, ZipDeflate, Unzip, UnzipInflate } = require('fflate');
const { sealer, opener, isSealed, MAGIC } = require('./seal');
const { cleanPath } = require('../collab/paths');

const FORMAT = 'integra-package';
const VERSION = 1;
const MAX_ENTRIES = 20000;
const KINDS = {
  feeds: { total: 50 * 1024 ** 2, entry: 10 * 1024 ** 2, ext: 'integrafeeds' },
  atlas: { total: 200 * 1024 ** 2, entry: 120 * 1024 ** 2, ext: 'integraatlas' },
  bundle: { total: 200 * 1024 ** 2, entry: 100 * 1024 ** 2, ext: 'integrabundle' },
  vault: { total: 20 * 1024 ** 3, entry: 256 * 1024 ** 2, ext: 'integravault' },
};
const sha = () => crypto.createHash('sha256');
const fail = (message) => Object.assign(new Error(message), { code: 'package' });

/**
 * Write a package to `file`. `entries` is an array of { path, size, sha256, read: () => Buffer | AsyncIterable<Buffer> }
 * whose size and sha256 are known up front (a sealed vault already records both). `secret` ({ passphrase } or
 * { recoveryKey }) seals it; without one the zip is written as is.
 */
async function writePackage(file, meta, entries, secret = null) {
  const kind = KINDS[meta.kind];
  if (!kind) throw fail('Unknown package kind');
  const manifest = {
    format: FORMAT, version: VERSION, kind: meta.kind, id: meta.id || crypto.randomUUID(), title: String(meta.title || 'Untitled').slice(0, 200),
    created: new Date().toISOString(), app: { name: 'Integra', version: meta.appVersion || '' }, minReader: VERSION,
    entries: entries.map((e) => ({ path: e.path, size: e.size, sha256: e.sha256 })), sources: meta.sources || [], sealed: Boolean(secret),
  };
  const temp = `${file}.part-${process.pid}`;
  const fd = fs.openSync(temp, 'wx', 0o600);
  let error = null;
  try {
    const out = (chunk) => fs.writeSync(fd, chunk);
    const seal = secret ? sealer(out, secret) : null;
    const zip = new Zip((err, chunk, final) => {
      if (err) { error = err; return; }
      if (seal) { seal.push(chunk); if (final) seal.end(); } else out(chunk);
    });
    const add = async (name, source) => {
      const entry = new ZipDeflate(name, { level: 6 });
      zip.add(entry);
      if (Buffer.isBuffer(source) || typeof source === 'string') { entry.push(Buffer.from(source), true); return; }
      let held = null;
      for await (const chunk of source) { if (held) entry.push(held, false); held = Buffer.from(chunk); }
      entry.push(held || Buffer.alloc(0), true);
    };
    await add('manifest.json', JSON.stringify(manifest, null, 2));
    for (const e of entries) await add(e.path, await e.read());
    zip.end();
    if (error) throw error;
    fs.fsyncSync(fd);
  } catch (e) { fs.closeSync(fd); fs.rmSync(temp, { force: true }); throw e; }
  fs.closeSync(fd);
  fs.renameSync(temp, file);
  return manifest;
}

function checkManifest(m, expectKind) {
  if (!m || m.format !== FORMAT || !Number.isInteger(m.version)) throw fail('Not an Integra package');
  if ((m.minReader || 1) > VERSION) throw fail('Made by a newer Integra — update to open it');
  const kind = KINDS[m.kind];
  if (!kind || (expectKind && m.kind !== expectKind)) throw fail(`This is not ${expectKind ? `a ${expectKind} package` : 'a known package'}`);
  if (!Array.isArray(m.entries) || m.entries.length > MAX_ENTRIES) throw fail('Package lists too many files');
  let total = 0;
  const byPath = new Map();
  for (const e of m.entries) {
    if (!e || typeof e.path !== 'string' || cleanPath(e.path) !== e.path || e.path === 'manifest.json') throw fail('Package names a file it may not hold');
    if (!Number.isSafeInteger(e.size) || e.size < 0 || e.size > kind.entry) throw fail(`${e.path} is too large`);
    if (!/^[0-9a-f]{64}$/.test(e.sha256 || '')) throw fail('Package manifest is damaged');
    if (byPath.has(e.path)) throw fail('Package lists a file twice');
    total += e.size; byPath.set(e.path, e);
  }
  if (total > kind.total) throw fail('Package is larger than Integra accepts for its kind');
  return { manifest: m, byPath };
}

/**
 * Read a package from `file`, calling `onManifest(manifest)` once (it may throw to refuse) and then
 * `onEntry({ path, size }, bytes)` for each checked entry, in package order. Entries are buffered one at a time up
 * to their kind's per-entry cap. `secret` opens a sealed package; `needsSecret` reports when one is required.
 */
async function readPackage(file, { expectKind, secret, onManifest, onEntry, limits = {} }) {
  const stream = fs.createReadStream(file, { highWaterMark: 256 * 1024 });
  let checked = null, seen = 0, problem = null, sealedOpen = null, firstChunk = true;
  const done = new Set();
  const queue = [];
  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  unzip.onfile = (f) => {
    const name = f.name;
    if (seen === 0 && name !== 'manifest.json') { problem ||= fail('Package must begin with its manifest'); return; }
    seen += 1;
    const parts = []; let size = 0; const h = sha();
    const limit = name === 'manifest.json' ? 4 * 1024 ** 2 : checked?.byPath.get(name)?.size;
    if (name !== 'manifest.json' && (limit === undefined || done.has(name))) { problem ||= fail(`Package holds a file its manifest does not list: ${name.slice(0, 80)}`); return; }
    f.ondata = (err, data, final) => {
      if (problem) return;
      if (err) { problem = fail('This package is damaged'); return; }
      size += data.length; h.update(data); parts.push(data);
      if (size > limit + (name === 'manifest.json' ? 0 : 0)) { problem = fail(`${name} is larger than its manifest says`); return; }
      if (!final) return;
      const bytes = Buffer.concat(parts);
      if (name === 'manifest.json') {
        let m; try { m = JSON.parse(bytes.toString('utf8')); } catch { problem = fail('Package manifest is damaged'); return; }
        try { checked = checkManifest(m, expectKind);
          if (m.entries.length > (limits.entries ?? MAX_ENTRIES) || m.entries.some(e => e.size > (limits.entry ?? Infinity)) || m.entries.reduce((n, e) => n + e.size, 0) > (limits.total ?? Infinity)) throw fail('Package exceeds the preview limit');
          queue.push(() => onManifest?.(m)); } catch (e) { problem = e; }
        return;
      }
      const want = checked.byPath.get(name);
      if (size !== want.size || h.digest('hex') !== want.sha256) { problem = fail(`${name} does not match its manifest`); return; }
      done.add(name);
      queue.push(() => onEntry?.({ path: name, size }, bytes));
    };
    f.start();
  };
  const feed = (plain, final) => unzip.push(plain, final);
  const drain = async () => { while (queue.length && !problem) await queue.shift()(); };
  for await (const chunk of stream) {
    if (firstChunk) {
      firstChunk = false;
      if (isSealed(chunk.subarray(0, MAGIC.length))) {
        if (!secret) throw Object.assign(fail('This package is sealed'), { code: 'needs-secret' });
        sealedOpen = opener((plain) => feed(plain, false), secret);
      }
    }
    if (sealedOpen) sealedOpen.push(chunk); else feed(chunk, false);
    if (problem) throw problem;
    await drain();
    if (problem) throw problem;
  }
  if (sealedOpen) sealedOpen.end();
  feed(new Uint8Array(0), true);
  await drain();
  if (problem) throw problem;
  if (!checked) throw fail('Not an Integra package');
  if (done.size !== checked.byPath.size) throw fail('Package is missing files its manifest lists');
  return checked.manifest;
}

module.exports = { writePackage, readPackage, checkManifest, KINDS, FORMAT };
