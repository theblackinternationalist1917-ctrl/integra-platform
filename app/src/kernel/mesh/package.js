'use strict';
/*
 * Universal Portable `.integra` Package Engine & Public Commons Catalog.
 *
 * One canonical signed package format across Solo Cells, Working-Group Subnets,
 * Global Networks, offline `.integra` archives, and non-commercial Public Commons mirrors.
 * A solo Plan, Atlas, Curriculum, News Set, Studio Widget, Skill, or LoRA adapter is
 * byte-for-byte identical whether used offline by one person or mounted in a collective network.
 */
const { zipSync, unzipSync } = require('fflate');
const { hashObject, signEnvelope, verifyEnvelope } = require('./crypto');

const PACKAGE_KINDS = Object.freeze([
  'plan', 'atlas', 'news_set', 'curriculum', 'drop', 'browser_clip',
  'widget', 'skill', 'lora', 'trace_pack', 'cell_snapshot', 'module',
]);

const REL_PATH = /^(?!\/)(?!.*\.\.)[A-Za-z0-9._/@ -]{1,240}$/;

function assertRelPath(rel) {
  const norm = String(rel || '').replace(/\\/g, '/');
  if (!REL_PATH.test(norm)) throw new Error(`Unsafe package file path: ${rel}`);
  return norm;
}

/**
 * Create a signed canonical Integra package stored in CAS.
 * @param {object} opts
 * @param {import('./cas').CasStore} opts.cas
 * @param {object} opts.identity - Ed25519 identity
 * @param {string} opts.kind - One of PACKAGE_KINDS
 * @param {string} opts.title
 * @param {Record<string, Buffer|string>} opts.files - Relative path -> bytes/UTF-8 string
 * @param {object} [opts.meta] - Domain metadata (e.g. plan schema, tags, license, commons summary)
 * @param {string|null} [opts.parentHash] - Previous manifest hash for version lineage
 * @param {string} [opts.originScope] - 'solo' | 'subnet' | 'global' | 'commons'
 * @param {string|null} [opts.areaId] - Optional area scope
 * @param {boolean} [opts.publicCommons] - True if keys travel in manifest for open Public Commons use
 */
async function createPackage({
  cas,
  identity,
  kind,
  id,
  title,
  files,
  meta = {},
  parentHash = null,
  originScope = 'solo',
  areaId = null,
  dependencies = [],
  publicCommons = true,
}) {
  if (!PACKAGE_KINDS.includes(kind)) throw new Error(`Unsupported package kind: ${kind}`);
  if (!title || typeof title !== 'string') throw new Error('Package title is required');
  if (!files || typeof files !== 'object' || !Object.keys(files).length) {
    throw new Error('Package must contain at least one file');
  }

  const entries = [];
  let totalBytes = 0;
  for (const [rawPath, rawContent] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    const relPath = assertRelPath(rawPath);
    const bytes = Buffer.isBuffer(rawContent) ? rawContent : Buffer.from(String(rawContent), 'utf8');
    const desc = await cas.putBytes(bytes, { aadPrefix: `${kind}:${id || title}:${relPath}` });
    totalBytes += bytes.length;
    entries.push({
      path: relPath,
      size: desc.size,
      plaintextHash: desc.plaintextHash,
      aadPrefix: desc.aadPrefix,
      // For open Public Commons / portable packages, file key travels in the signed manifest;
      // for sealed/private drops, caller strips keyHex and wraps it per Area Epoch Key.
      keyHex: publicCommons ? desc.keyHex : null,
      chunks: desc.chunks,
    });
  }

  const payload = {
    manifestVersion: 2,
    kind,
    id: id || hashObject({ kind, title, ts: Date.now(), signer: identity.publicKey }).slice(0, 24),
    title: title.slice(0, 140),
    parentHash: parentHash || null,
    originScope,
    areaId,
    createdAt: new Date().toISOString(),
    totalBytes,
    dependencies: [...dependencies],
    meta,
    files: entries,
  };

  const manifest = signEnvelope(payload, identity.secretKey, identity.publicKey);
  const manifestHash = hashObject(manifest, 'integra:pkg:manifest:v2');
  return { manifest, manifestHash };
}

/** Verify a signed package manifest's signature, schema, and path safety. */
function verifyPackageManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') throw new Error('Missing package manifest');
  if (manifest.manifestVersion !== 2) throw new Error('Unsupported package manifest version');
  if (!PACKAGE_KINDS.includes(manifest.kind)) throw new Error(`Invalid package kind: ${manifest.kind}`);
  if (!verifyEnvelope(manifest)) throw new Error('Package manifest failed Ed25519 signature check');
  if (!Array.isArray(manifest.files) || !manifest.files.length) throw new Error('Package has no files');
  for (const f of manifest.files) assertRelPath(f.path);
  return hashObject(manifest, 'integra:pkg:manifest:v2');
}

/** Extract all verified files of a package from CAS (optionally pulling missing chunks from peers). */
async function readPackageFiles(manifest, cas, { peers = [], keyResolver = null } = {}) {
  verifyPackageManifest(manifest);
  const allChunks = manifest.files.flatMap((f) => f.chunks);
  if (peers.length) await cas.fetchFromPeers(allChunks, peers);
  const out = {};
  for (const f of manifest.files) {
    const keyHex = keyResolver ? keyResolver(f) : f.keyHex;
    out[f.path] = await cas.getBytes(f, keyHex);
  }
  return out;
}

/** Export a portable offline `.integra` archive (manifest + all encrypted CAS chunks). */
async function exportArchive(manifest, cas) {
  verifyPackageManifest(manifest);
  const archiveMap = {
    'manifest.json': Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
  };
  for (const f of manifest.files) {
    for (const c of f.chunks) {
      archiveMap[`chunks/${c.cipherHash}`] = await cas.getCipherChunk(c.cipherHash);
    }
  }
  return Buffer.from(zipSync(archiveMap, { level: 0 })); // Chunks are already encrypted (incompressible)
}

/** Import a portable `.integra` archive into CAS, verifying signature and every chunk hash. */
async function importArchive(archiveBytes, cas) {
  const files = unzipSync(new Uint8Array(archiveBytes));
  if (!files['manifest.json']) throw new Error('Archive is missing manifest.json');
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'));
  const manifestHash = verifyPackageManifest(manifest);
  for (const f of manifest.files) {
    for (const c of f.chunks) {
      const entry = files[`chunks/${c.cipherHash}`];
      if (!entry) throw new Error(`Archive is missing chunk ${c.cipherHash.slice(0, 12)}`);
      await cas.putCipherChunk(Buffer.from(entry), c.cipherHash);
    }
  }
  return { manifest, manifestHash };
}

/**
 * Public Commons Catalog (Non-Commercial, Zero-Gatekeeper Federated Mirror).
 * Holds signed manifests + tags + searchable metadata; any Solo Cell, Subnet, or Global Network
 * can publish, browse, verify, and mount identical `.integra` packages.
 */
class CommonsCatalog {
  constructor() {
    this.entries = new Map(); // manifestHash -> { manifest, manifestHash, mirrors: Set<string> }
  }

  register(manifest, mirrorUrl = 'local') {
    const manifestHash = verifyPackageManifest(manifest);
    const existing = this.entries.get(manifestHash);
    if (existing) {
      existing.mirrors.add(mirrorUrl);
      return manifestHash;
    }
    this.entries.set(manifestHash, { manifest, manifestHash, mirrors: new Set([mirrorUrl]) });
    return manifestHash;
  }

  search({ query = '', kind = null, tag = null, author = null } = {}) {
    const q = String(query || '').trim().toLowerCase();
    const out = [];
    for (const item of this.entries.values()) {
      const m = item.manifest;
      if (kind && m.kind !== kind) continue;
      if (author && m.signer !== author) continue;
      const tags = Array.isArray(m.meta?.tags) ? m.meta.tags : [];
      if (tag && !tags.includes(tag)) continue;
      if (q) {
        const hay = `${m.title} ${m.kind} ${tags.join(' ')} ${m.meta?.summary || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      out.push({
        manifestHash: item.manifestHash,
        id: m.id,
        kind: m.kind,
        title: m.title,
        author: m.signer,
        parentHash: m.parentHash,
        totalBytes: m.totalBytes,
        tags,
        summary: m.meta?.summary || '',
        mirrors: [...item.mirrors],
        manifest: m,
      });
    }
    return out.sort((a, b) => a.title.localeCompare(b.title));
  }
}

module.exports = {
  PACKAGE_KINDS,
  createPackage,
  verifyPackageManifest,
  readPackageFiles,
  exportArchive,
  importArchive,
  CommonsCatalog,
};
