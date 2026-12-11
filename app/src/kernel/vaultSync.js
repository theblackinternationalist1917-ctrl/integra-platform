'use strict';
/*
 * Live Vault & Preserved-Surface Indexer for WorkspaceGraph.
 *
 * Strictly obeys Integra's storage seam: reads vault contents ONLY through the
 * `vault` seam API (`tree`, `readBytes`, `exists`) — never raw `fs` on vault folders —
 * so sealed vaults decrypt transparently and sealed areas stay isolated in RAM SQLite.
 */
const path = require('node:path');
const { createPackage } = require('./mesh/package');

const INDEXABLE_EXTS = new Set([
  '.md', '.markdown', '.txt', '.docx', '.pdf', '.xlsx', '.csv', '.tsv',
  '.json', '.js', '.ts', '.py', '.html', '.css', '.sql', '.yaml', '.yml',
]);
const MAX_INDEX_BYTES = 16 * 1024 * 1024; // 16 MiB cap per single indexed document

function* vaultFiles(nodes) {
  for (const node of nodes || []) {
    if (node?.kind === 'file' && node.path) yield node;
    else if (node?.children) yield* vaultFiles(node.children);
  }
}

function inferKind(relPath) {
  const lower = String(relPath || '').toLowerCase();
  if (lower.endsWith('.plan.json') || lower.includes('/plans/')) return 'plan';
  if (lower.endsWith('.atlas.json') || lower.includes('/atlas/')) return 'atlas';
  if (lower.endsWith('.curriculum.json') || lower.includes('/curricula/')) return 'curriculum';
  if (lower.endsWith('.news.json') || lower.includes('/news/')) return 'news_set';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'note';
  return 'file';
}

function inferArea(relPath, areaResolver = null) {
  if (typeof areaResolver === 'function') {
    const resolved = areaResolver(relPath);
    if (resolved) return resolved;
  }
  const norm = String(relPath || '').replace(/\\/g, '/');
  if (/(^|\/)sealed[-_/]/i.test(norm)) return 'sealed-vault';
  return 'general';
}

class VaultGraphSync {
  /**
   * @param {object} opts
   * @param {import('./index').IntegraKernel} opts.kernel
   */
  constructor({ kernel }) {
    this.kernel = kernel;
    this.lastSyncAt = 0;
    this.indexedCount = 0;
    this.owner = null;
    this.files = new Map();
    this.syncing = null;
  }

  clear() {
    this.owner = null;
    this.files.clear();
    this.syncing = null;
    this.lastSyncAt = 0;
    this.indexedCount = 0;
    this.kernel.graph.clearVault();
  }

  async syncVault(vault) {
    if (!vault?.isOpen) return { indexed: 0, skipped: 0 };
    if (this.owner?.vault !== vault || !this.owner.isCurrent()) {
      this.clear();
      const { root, generation } = vault;
      const owner = { vault, isCurrent: () => {
        if (owner !== this.owner || !vault.isOpen || vault.root !== root || vault.generation !== generation) return false;
        try { vault.assertReadable?.(); return true; } catch { return false; }
      } };
      this.owner = owner;
    }
    if (this.syncing) return this.syncing;
    const pending = this.#sync(this.owner);
    this.syncing = pending;
    try { return await pending; }
    finally { if (this.syncing === pending) this.syncing = null; }
  }

  async #sync(owner) {
    const { vault } = owner;
    const tree = await vault.tree();
    const seen = new Set();
    let indexed = 0;
    let skipped = 0;

    for (const { path: rawRel, mtimeMs, size } of vaultFiles(tree)) {
      if (!owner.isCurrent()) break;
      const rel = rawRel.replace(/\\/g, '/').replace(/^\/+/, '');
      if (rel.startsWith('.integra/') || rel.includes('/.git/') || size > MAX_INDEX_BYTES
          || !INDEXABLE_EXTS.has(path.extname(rel).toLowerCase())) { skipped += 1; continue; }

      const uri = `solo://solo-local/${rel}`;
      const previous = this.files.get(uri);
      if (mtimeMs > 0 && previous?.mtimeMs === mtimeMs && previous.size === size) {
        seen.add(uri);
        continue;
      }
      try {
        const bytes = await vault.readBytes(rel);
        if (!bytes || bytes.length > MAX_INDEX_BYTES) { skipped += 1; continue; }
        if (!owner.isCurrent()) break;
        await this.kernel.graph.indexItem({
          uri,
          areaId: vault.sealed ? 'sealed-vault' : inferArea(rel),
          kind: inferKind(rel),
          bytes,
          vaultOwner: owner,
        });
        if (!owner.isCurrent()) break;
        this.files.set(uri, { mtimeMs, size });
        seen.add(uri);
        indexed += 1;
      } catch {
        skipped += 1;
      }
    }

    if (!owner.isCurrent()) return { indexed: 0, skipped: 0 };
    for (const uri of this.files.keys()) {
      if (seen.has(uri)) continue;
      this.kernel.graph.removeItem(uri, undefined, owner);
      this.files.delete(uri);
    }
    this.lastSyncAt = Date.now();
    this.indexedCount = this.files.size;
    return { indexed, skipped, syncedAt: this.lastSyncAt };
  }

  /** Index a single domain object from preserved features (Plans, Atlas, News, Curricula, Chat). */
  async indexDomainSurface({ scope = 'solo', scopeId = 'solo-local', areaId = 'general', kind, id, title, data }) {
    const uri = `${scope}://${scopeId}/${kind}/${id}`;
    return this.kernel.graph.indexItem({ uri, scope, areaId, kind, title, bytes: data });
  }

  /**
   * Capture a web page clipped in Integra's built-in Browser as a signed `.integra` `browser_clip`
   * package in CAS AND index it immediately into WorkspaceGraph for offline OSINT citation!
   */
  async captureBrowserClip({ url, title, text, html = '', scope = 'solo', scopeId = 'solo-local', areaId = 'general', tags = [] }) {
    if (!url || !/^https?:\/\//i.test(String(url))) throw new Error('Browser clip requires an HTTP(S) URL');
    const capturedAt = new Date().toISOString();
    const clipObj = { url, title: title || url, capturedAt, text: String(text || ''), tags };
    const files = {
      'clip.json': JSON.stringify(clipObj, null, 2),
      'article.md': `# ${clipObj.title}\n\nSource: ${url}\nCaptured: ${capturedAt}\n\n${clipObj.text}`,
    };
    if (html) files['snapshot.html'] = String(html);

    const { manifest, manifestHash } = await createPackage({
      cas: this.kernel.cas,
      identity: this.kernel.identity,
      kind: 'browser_clip',
      title: clipObj.title,
      files,
      meta: { url, capturedAt, tags: ['browser-clip', ...tags] },
      originScope: scope,
      areaId,
      publicCommons: !String(areaId).startsWith('sealed'),
    });
    const mounted = await this.kernel.mountPackageIntoGraph(manifest, { scope, scopeId, areaId });
    return { manifest, manifestHash, ...mounted };
  }
}

module.exports = { VaultGraphSync, INDEXABLE_EXTS, inferKind, inferArea };
