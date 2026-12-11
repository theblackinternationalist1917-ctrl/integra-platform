'use strict';
/*
 * Unified Network / Subnet Drop & Public Commons Bridge (`src/kernel/networkBridge.js`).
 *
 * Consolidates shared collaboration under Fractal Networks while clearly separating:
 * - Global Networks (`global://<id>`) — overarching program, commons catalog, global chat/calls, Forge LoRAs.
 * - Subnets (`subnet://<globalId>/<subnetId>`) — working-group cells with scoped causal ACLs & mirror survival.
 * - Solo Cells (`solo://<id>`) — individual workstations speaking the EXACT SAME `.integra` package format!
 *
 * Eliminates legacy 5 MB / 8 MB base64-in-Yjs ceilings by storing ALL drops & packages in encrypted CAS.
 */
const mesh = require('./mesh');
const { createHttpSeedClient } = require('./mesh/commonsTransport');

class NetworkCommonsBridge {
  /**
   * @param {object} opts
   * @param {import('./index').IntegraKernel} opts.kernel
   */
  constructor({ kernel }) {
    this.kernel = kernel;
    this.seedPeers = new Map(); // seedId -> BlindSeedPeer
    this.remoteSeeds = new Map(); // normalizedUrl -> { url, client, status }
  }

  attachSeedPeer(seedPeer) {
    this.seedPeers.set(seedPeer.id, seedPeer);
    return seedPeer.id;
  }

  /** Attach a remote HTTP Blind Encrypted Seed Peer / Public Commons mirror URL. */
  async addRemoteSeed(baseUrl, { checkHealth = true } = {}) {
    const parsed = new URL(String(baseUrl || '').trim());
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Seed URL must use http:// or https://');
    const url = parsed.toString().replace(/\/+$/, '');
    const client = createHttpSeedClient(url);
    let online = false, blind = true, seedId = url;
    if (checkHealth) {
      try {
        const h = await client.health();
        online = Boolean(h?.ok);
        blind = h?.blind !== false;
        if (h?.id) seedId = String(h.id);
      } catch { online = false; }
    }
    const entry = { url, id: seedId, online, blind, client, addedAt: new Date().toISOString() };
    this.remoteSeeds.set(url, entry);
    return { url, id: seedId, online, blind };
  }

  removeRemoteSeed(baseUrl) {
    const url = String(baseUrl || '').trim().replace(/\/+$/, '');
    return { removed: this.remoteSeeds.delete(url), url };
  }

  listRemoteSeeds() {
    return [...this.remoteSeeds.values()].map(({ url, id, online, blind, addedAt }) => ({
      url, id, online, blind, addedAt,
    }));
  }

  /** Fetch & cryptographically verify signed Public Commons manifests from all attached remote HTTP mirrors. */
  async syncCommonsFromSeeds({ query = '', acceptApprovals } = {}) {
    let synced = 0;
    const errors = [];
    const approvalErrors = [];
    for (const entry of this.remoteSeeds.values()) {
      try {
        const res = await entry.client.fetchCommonsCatalog(query);
        entry.online = true;
        for (const item of res?.packages || []) {
          const manifest = item?.manifest || item;
          if (!manifest?.signature || !manifest?.files) continue;
          try {
            this.kernel.commons.register(manifest, entry.url);
            synced += 1;
          } catch { /* reject invalid/unsigned manifests silently */ }
        }
      } catch (err) {
        entry.online = false;
        errors.push({ url: entry.url, error: String(err?.message || err) });
      }
      if (acceptApprovals) {
        try {
          const snapshot = await entry.client.fetchCommonsApprovals();
          if (snapshot) await acceptApprovals(snapshot);
        } catch (err) {
          approvalErrors.push({ url: entry.url, error: String(err?.message || err) });
        }
      }
    }
    return { synced, total: this.kernel.commons.entries.size, errors, approvalErrors, seeds: this.listRemoteSeeds() };
  }

  /** Create a Global Network or a Working-Group Subnet nested under a Global Network. */
  createNetworkScope({ id, kind, title, parentGlobalId = null, initialStewards = [] }) {
    if (!['global', 'subnet'].includes(kind)) {
      throw new Error('Network scope kind must be "global" or "subnet"');
    }
    const scope = this.kernel.topology.createScope({ id, kind, title, parentGlobalId, initialStewards });
    // Mirror signed ACL log to attached Blind Seed Peers for cross-timezone / node-loss survival.
    for (const seed of this.seedPeers.values()) {
      seed.storeAclLog(scope.id, scope.acl.exportLog());
    }
    return {
      id: scope.id,
      kind: scope.kind,
      title: scope.title,
      parentGlobalId: scope.parentGlobalId,
      uriPrefix: this.kernel.topology.uriPrefix(scope.id),
      rootEpoch: scope.acl.state.rootEpoch,
    };
  }

  /**
   * Publish ANY portable Integra asset (Plan, Atlas, News Set, Curriculum, Peer File Drop,
   * Live Studio Widget, Skill, LoRA, or Cell Snapshot) into a Solo Cell, Subnet, Global Network,
   * and optionally the Public Commons — with ZERO format conversion!
   */
  async publishPackage({
    targetScopeId = 'solo-local',
    kind,
    title,
    files,
    meta = {},
    parentHash = null,
    areaId = 'general',
    publishToCommons = false,
    mountInGraph = true,
  }) {
    const scope = this.kernel.topology.getScope(targetScopeId);
    const { manifest, manifestHash } = await mesh.createPackage({
      cas: this.kernel.cas,
      identity: this.kernel.identity,
      kind,
      title,
      files,
      meta,
      parentHash,
      originScope: scope.kind,
      areaId,
      publicCommons: publishToCommons || !String(areaId).startsWith('sealed'),
    });

    this.kernel.topology.publishManifest(targetScopeId, manifest);

    // Replicate ciphertext chunks & signed manifest to attached local & remote HTTP Blind Seed Peers.
    for (const seed of this.seedPeers.values()) {
      seed.storeManifest(targetScopeId, manifest);
      for (const f of manifest.files) {
        for (const c of f.chunks) {
          const cipher = await this.kernel.cas.getCipherChunk(c.cipherHash);
          await seed.storeCipherChunk(targetScopeId, cipher, c.cipherHash);
        }
      }
    }
    for (const remote of this.remoteSeeds.values()) {
      try {
        for (const f of manifest.files) {
          for (const c of f.chunks) {
            const cipher = await this.kernel.cas.getCipherChunk(c.cipherHash);
            await remote.client.pushCipherChunk(targetScopeId, c.cipherHash, cipher);
          }
        }
        await remote.client.pushManifest(targetScopeId, manifest, { publicCommons: publishToCommons });
        remote.online = true;
      } catch { remote.online = false; }
    }

    if (publishToCommons) {
      this.kernel.commons.register(manifest, `integra://${targetScopeId}`);
    }

    let mounted = null;
    if (mountInGraph) {
      mounted = await this.kernel.mountPackageIntoGraph(manifest, {
        scope: scope.kind,
        scopeId: scope.id,
        areaId,
      });
    }
    return { manifest, manifestHash, scopeKind: scope.kind, mounted };
  }

  /** List the Peer Submission Inbox / published packages inside any Global Network or Subnet. */
  listInbox(scopeId, { kind = null } = {}) {
    const scope = this.kernel.topology.getScope(scopeId);
    const items = [];
    for (const [manifestHash, m] of scope.manifests.entries()) {
      if (kind && m.kind !== kind) continue;
      items.push({
        manifestHash,
        id: m.id,
        kind: m.kind,
        title: m.title,
        author: m.signer,
        parentHash: m.parentHash,
        createdAt: m.createdAt,
        totalBytes: m.totalBytes,
        fileCount: m.files.length,
        tags: m.meta?.tags || [],
        summary: m.meta?.summary || '',
      });
    }
    return items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  /**
   * Pull any package from the Public Commons (or another scope) and mount it seamlessly
   * into either a Solo user setup OR a Subnet/Global Network!
   */
  async installFromCommons(manifestHash, { targetScopeId = 'solo-local', areaId = 'general', peers = [] } = {}) {
    const entry = this.kernel.commons.entries.get(manifestHash);
    if (!entry) throw new Error(`Commons package not found: ${manifestHash}`);
    const scope = this.kernel.topology.getScope(targetScopeId);
    const allPeers = [
      ...peers,
      ...[...this.seedPeers.values()].map((s) => s.asFetchPeer()),
      ...[...this.remoteSeeds.values()].map((s) => s.client.asFetchPeer()),
    ];
    const mounted = await this.kernel.mountPackageIntoGraph(entry.manifest, {
      scope: scope.kind,
      scopeId: scope.id,
      areaId,
      peers: allPeers,
    });
    return { manifest: entry.manifest, targetScopeId, ...mounted };
  }

  /** Export any published manifest as a single offline `.integra` portable archive buffer. */
  async exportPortableArchive(scopeId, manifestHash) {
    const scope = this.kernel.topology.getScope(scopeId);
    const manifest = scope.manifests.get(manifestHash);
    if (!manifest) throw new Error(`Manifest not found in ${scopeId}: ${manifestHash}`);
    return mesh.exportArchive(manifest, this.kernel.cas);
  }

  /** Import an offline `.integra` file directly into Solo, Subnet, or Global Network + WorkspaceGraph. */
  async importPortableArchive(archiveBytes, { targetScopeId = 'solo-local', areaId = 'general', registerCommons = false } = {}) {
    const { manifest, manifestHash } = await mesh.importArchive(archiveBytes, this.kernel.cas);
    const scope = this.kernel.topology.getScope(targetScopeId);
    if (registerCommons) this.kernel.commons.register(manifest, 'offline-archive');
    const mounted = await this.kernel.mountPackageIntoGraph(manifest, {
      scope: scope.kind,
      scopeId: scope.id,
      areaId,
    });
    return { manifest, manifestHash, ...mounted };
  }

  /** Organic Centralism Survival: restart a vanished Global Network from any surviving Subnet mirror. */
  restartGlobalFromSubnet(survivingSubnetId, globalId, opts) {
    const restarted = this.kernel.topology.restartGlobalFromMirror(survivingSubnetId, globalId, opts);
    return {
      id: restarted.id,
      kind: restarted.kind,
      rootEpoch: restarted.acl.state.rootEpoch,
      manifestCount: restarted.manifests.size,
    };
  }
}

module.exports = { NetworkCommonsBridge };
