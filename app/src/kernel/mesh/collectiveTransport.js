'use strict';
/*
 * CollectiveAI Mesh Compute & Federated Forge CAS Exchange (`src/kernel/mesh/collectiveTransport.js`).
 *
 * Handles:
 * 1. Signed Compute Capability Card advertisement & peer discovery (Ed25519 verified, TTL-pruned).
 * 2. Task-level `swarm_dispatch(placement="mesh")` routing with strict CapGate + Sealed Local-Only
 *    enforcement and graceful peer-drop failover.
 * 3. Federated Forge LoRA delta packaging (`kind: 'lora'`) & parallel CAS distribution across peers
 *    and Blind Seed mirrors for eval-gated Decoupled DiLoCo adoption.
 */
const crypto = require('node:crypto');
const { signEnvelope, verifyEnvelope, hashObject } = require('./crypto');
const { createPackage, verifyPackageManifest, readPackageFiles } = require('./package');

const DEFAULT_CARD_TTL_MS = 5 * 60 * 1000;
const DEFAULT_DISPATCH_TIMEOUT_MS = 30 * 1000;

function hasSealedArea(areaIds = []) {
  return (Array.isArray(areaIds) ? areaIds : []).some((a) => String(a || '').startsWith('sealed'));
}

class CollectiveTransport {
  /**
   * @param {object} opts
   * @param {import('../index').IntegraKernel} opts.kernel
   */
  constructor({ kernel }) {
    this.kernel = kernel;
    this.peerCards = new Map();       // peerId -> { card, envelope, receivedAt }
    this.peerHandlers = new Map();    // peerId -> async (signedRequest) => signedResponse
    this.loraManifests = new Map();   // manifestHash -> { manifest, manifestHash, scopeId, receivedAt }
    this.localHandler = null;         // optional local task handler when this node serves peers
    this.broadcastFn = null;          // optional Hyperswarm / collab frame broadcaster
  }

  /** Attach a network broadcaster (e.g. Hyperswarm topic or CollabService channel). */
  setBroadcaster(fn) {
    this.broadcastFn = typeof fn === 'function' ? fn : null;
  }

  /** Register a direct peer transport handler (for live Hyperswarm sockets or in-process mesh tests). */
  registerPeerHandler(peerId, handler) {
    this.peerHandlers.set(String(peerId), handler);
  }

  unregisterPeerHandler(peerId) {
    this.peerHandlers.delete(String(peerId));
  }

  /** Build & sign this node's Compute Capability Card from live LocalModelRegistry hardware state. */
  buildLocalCard({ specialists = ['red'], slotsFree = 1, accepts = ['map_worker'], ttlMs = DEFAULT_CARD_TTL_MS } = {}) {
    const hw = this.kernel.models?.hardware || { ramGb: 8 };
    const tier = hw.ramGb >= 32 ? 'workstation-32b' : hw.ramGb >= 16 ? 'desktop-16g' : 'edge-4b';
    const adapters = [...(this.kernel.models?.adapters?.keys?.() || [])];
    const payload = {
      type: 'collective_capability_card_v1',
      peer_id: this.kernel.identity.publicKey,
      specialists: [...new Set(specialists)],
      tier,
      slots_free: Math.max(0, Number(slotsFree) || 0),
      accepts: [...new Set(accepts)],
      lora_adapters: adapters,
      sealed_refusal: true,
      issued_at: Date.now(),
      ttl_ms: Math.max(5000, Number(ttlMs) || DEFAULT_CARD_TTL_MS),
    };
    const envelope = signEnvelope(payload, this.kernel.identity.secretKey, this.kernel.identity.publicKey);
    if (this.broadcastFn) {
      try { this.broadcastFn({ channel: 'collective:card', envelope }); } catch { /* best-effort */ }
    }
    return envelope;
  }

  /** Verify & record an incoming peer's Ed25519-signed Compute Capability Card. */
  ingestPeerCard(envelope, now = Date.now()) {
    if (!verifyEnvelope(envelope)) throw new Error('Refusing unsigned or tampered capability card');
    const card = envelope;
    if (card.type !== 'collective_capability_card_v1') throw new Error('Invalid capability card type');
    if (card.peer_id !== card.signer) throw new Error('Capability card peer_id does not match Ed25519 signer');
    if (card.peer_id === this.kernel.identity.publicKey) return null; // ignore own echo
    const expiresAt = Number(card.issued_at || 0) + Number(card.ttl_ms || DEFAULT_CARD_TTL_MS);
    if (expiresAt < now) throw new Error('Capability card expired');
    const record = { card, envelope, receivedAt: now, expiresAt };
    this.peerCards.set(card.peer_id, record);
    return card;
  }

  /** Return all live, unexpired peer Compute Capability Cards (consumable by Python `MeshComputeScheduler`). */
  listPeerCards(now = Date.now()) {
    const out = [];
    for (const [peerId, rec] of this.peerCards.entries()) {
      if (rec.expiresAt < now) {
        this.peerCards.delete(peerId);
        continue;
      }
      out.push({
        peer_id: rec.card.peer_id,
        specialists: rec.card.specialists,
        tier: rec.card.tier,
        slots_free: rec.card.slots_free,
        accepts: rec.card.accepts,
        lora_adapters: rec.card.lora_adapters || [],
      });
    }
    return out;
  }

  /**
   * Dispatch a read-only `WorkerTask` to an online mesh peer.
   * Hard invariants:
   * - NEVER dispatches tasks referencing any `sealed*` area (raises `SEALED_LOCAL_ONLY`).
   * - Requires active CapGate lease with Ring 1 session mesh-dispatch grant.
   * - Verifies peer authorization in `FractalTopology` when `scopeId` is supplied.
   * - Signs request & verifies peer's Ed25519-signed result envelope.
   */
  async dispatchTask({ leaseId, peerId, task, scopeId = null, timeoutMs = DEFAULT_DISPATCH_TIMEOUT_MS }) {
    const areaIds = Array.isArray(task?.area_ids) ? task.area_ids : ['general'];
    if (hasSealedArea(areaIds)) {
      const err = new Error('Sealed vault content is strictly local-only and can never leave this device');
      err.code = 'SEALED_LOCAL_ONLY';
      throw err;
    }
    this.kernel.capGate.assertCanDispatchMesh(leaseId, areaIds);
    if (scopeId) {
      const auth = this.kernel.topology.authorize(scopeId, peerId, 'ai', { areaId: areaIds[0] || null, write: false });
      if (!auth.allowed) throw new Error(`Peer ${peerId.slice(0, 8)} is not authorized for scope ${scopeId}: ${auth.reason}`);
    }
    const handler = this.peerHandlers.get(String(peerId));
    if (!handler) throw new Error(`Mesh peer ${String(peerId).slice(0, 10)} is offline or unreachable`);

    const reqId = crypto.randomBytes(12).toString('hex');
    const requestEnvelope = signEnvelope({
      type: 'collective_task_request_v1',
      req_id: reqId,
      target_peer: peerId,
      scope_id: scopeId,
      task: {
        id: String(task?.id || reqId),
        goal: String(task?.goal || '').slice(0, 4000),
        specialist: String(task?.specialist || 'red'),
        read_uris: Array.isArray(task?.read_uris) ? task.read_uris.slice(0, 32) : [],
        area_ids: areaIds,
      },
      issued_at: Date.now(),
    }, this.kernel.identity.secretKey, this.kernel.identity.publicKey);

    const started = Date.now();
    const response = await Promise.race([
      Promise.resolve(handler(requestEnvelope)),
      new Promise((_, reject) => {
        const t = setTimeout(() => reject(new Error(`Mesh peer ${String(peerId).slice(0, 10)} timed out`)), timeoutMs);
        t.unref?.();
      }),
    ]);

    if (!verifyEnvelope(response)) throw new Error('Mesh peer returned an unsigned or tampered task response');
    if (response.signer !== peerId || response.req_id !== reqId) {
      throw new Error('Mesh peer response signer or req_id mismatch');
    }
    return {
      ok: Boolean(response.ok),
      peer_id: peerId,
      task_id: requestEnvelope.task.id,
      output: response.output ?? null,
      error: response.error || null,
      elapsed_ms: Date.now() - started,
    };
  }

  /** Handle an incoming signed mesh task request when this node is acting as a peer worker. */
  async handleIncomingTask(requestEnvelope, executor) {
    if (!verifyEnvelope(requestEnvelope)) throw new Error('Invalid signed mesh task request');
    if (requestEnvelope.type !== 'collective_task_request_v1') throw new Error('Unexpected mesh frame type');
    if (hasSealedArea(requestEnvelope.task?.area_ids)) {
      throw new Error('Refusing sealed area task on remote peer');
    }
    try {
      const output = await executor(requestEnvelope.task, requestEnvelope.signer);
      return signEnvelope({
        type: 'collective_task_result_v1',
        req_id: requestEnvelope.req_id,
        task_id: requestEnvelope.task.id,
        ok: true,
        output,
        completed_at: Date.now(),
      }, this.kernel.identity.secretKey, this.kernel.identity.publicKey);
    } catch (err) {
      return signEnvelope({
        type: 'collective_task_result_v1',
        req_id: requestEnvelope.req_id,
        task_id: requestEnvelope.task.id,
        ok: false,
        error: String(err?.message || err),
        completed_at: Date.now(),
      }, this.kernel.identity.secretKey, this.kernel.identity.publicKey);
    }
  }

  /**
   * Package and publish a Federated Forge LoRA delta as a signed `.integra` (`kind: 'lora'`)
   * asset over encrypted CAS + attached Blind Seed mirrors + Public Commons (optional).
   */
  async publishLoraDelta({
    targetScopeId = 'solo-local',
    specialist = 'red',
    baseModel = 'qwen3.5-4b',
    round = 1,
    title = null,
    deltaBytes,
    metrics = {},
    parentHash = null,
    publishToCommons = false,
  }) {
    const bytes = Buffer.isBuffer(deltaBytes) ? deltaBytes : Buffer.from(deltaBytes || '');
    if (!bytes.length) throw new Error('LoRA delta payload cannot be empty');
    const cleanSpec = String(specialist || 'red').toLowerCase();
    const pkgTitle = title || `${cleanSpec}-lora-r${round}`;
    const metaJson = Buffer.from(JSON.stringify({
      specialist: cleanSpec,
      baseModel: String(baseModel),
      round: Number(round) || 1,
      metrics,
      sha256: hashObject({ bytes: bytes.toString('base64') }, 'integra:forge:lora:v1'),
    }, null, 2), 'utf8');

    const published = await this.kernel.networks.publishPackage({
      targetScopeId,
      kind: 'lora',
      title: pkgTitle,
      files: {
        'adapter.bin': bytes,
        'forge-meta.json': metaJson,
      },
      meta: { specialist: cleanSpec, baseModel, round, metrics, tags: ['forge', 'lora', cleanSpec] },
      parentHash,
      publishToCommons,
      mountInGraph: false,
    });
    this.loraManifests.set(published.manifestHash, {
      manifest: published.manifest,
      manifestHash: published.manifestHash,
      scopeId: targetScopeId,
      receivedAt: Date.now(),
    });
    if (this.broadcastFn) {
      try { this.broadcastFn({ channel: 'forge:lora', scopeId: targetScopeId, manifest: published.manifest }); } catch { /* best-effort */ }
    }
    return published;
  }

  /** Verify and ingest a peer-announced Federated Forge LoRA manifest for eval-gated adoption. */
  ingestLoraManifest(manifest, scopeId = 'global') {
    const manifestHash = verifyPackageManifest(manifest);
    if (manifest.kind !== 'lora') throw new Error(`Expected kind "lora", got "${manifest.kind}"`);
    this.loraManifests.set(manifestHash, { manifest, manifestHash, scopeId, receivedAt: Date.now() });
    return manifestHash;
  }

  /** Fetch & verify a LoRA delta's bytes + metadata across local CAS & peers (ready for DiLoCo eval gate). */
  async fetchLoraDelta(manifestHash, { peers = [] } = {}) {
    const entry = this.loraManifests.get(manifestHash);
    if (!entry) throw new Error(`Unknown LoRA manifest: ${manifestHash}`);
    const fetchPeers = [
      ...peers,
      ...[...this.kernel.networks.seedPeers.values()].map((s) => s.asFetchPeer()),
      ...[...this.kernel.networks.remoteSeeds.values()].map((s) => s.client.asFetchPeer()),
    ];
    const files = await readPackageFiles(entry.manifest, this.kernel.cas, { peers: fetchPeers });
    const meta = files['forge-meta.json'] ? JSON.parse(files['forge-meta.json'].toString('utf8')) : {};
    return {
      manifestHash,
      manifest: entry.manifest,
      deltaBytes: files['adapter.bin'],
      meta,
    };
  }

  listLoraDeltas({ specialist = null } = {}) {
    const out = [];
    for (const entry of this.loraManifests.values()) {
      const m = entry.manifest;
      if (specialist && m.meta?.specialist !== specialist) continue;
      out.push({
        manifestHash: entry.manifestHash,
        title: m.title,
        specialist: m.meta?.specialist || 'red',
        baseModel: m.meta?.baseModel || '',
        round: m.meta?.round || 1,
        metrics: m.meta?.metrics || {},
        author: m.signer,
        totalBytes: m.totalBytes,
        scopeId: entry.scopeId,
      });
    }
    return out;
  }
}

module.exports = { CollectiveTransport, createPackage };
