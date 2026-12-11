'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { IntegraKernel, mesh } = require('../src/kernel');
const { shouldUseKernelTurn, buildKernelTurnPayload, resolveKernelProposal } = require('../src/kernel/proposalApply');

async function makeTempDir(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

test('Stage 4A: ProposalApply routes opted-in local chat onto IntegraHarness and resolves atomic CapGate proposals', async () => {
  const dir = await makeTempDir('integra-s4-prop-');
  const kernel = await new IntegraKernel({ dataDir: dir }).open();
  try {
    const capabilities = ['integra_kernel_v2'];
    const inspect = settings => shouldUseKernelTurn({ kernel, capabilities, settings });
    const optedIn = { provider: 'local', harness: 'kernel' };
    assert.equal(inspect({ provider: 'local' }), false);
    assert.equal(inspect({ provider: 'local', harness: 'legacy' }), false);
    assert.equal(inspect(optedIn), true);
    assert.equal(inspect({ provider: 'openai-compatible', harness: 'kernel' }), false);
    assert.equal(shouldUseKernelTurn({ kernel, settings: optedIn }), false);
    assert.equal(shouldUseKernelTurn({ kernel, capabilities, settings: optedIn, active: { task_kind: 'plan' } }), false);

    const payload = buildKernelTurnPayload({ kernel, sessionId: 's1', message: 'Check notes', task: { id: 't1' }, said: [{ role: 'user', content: 'hi' }] });
    assert.equal(payload.stream, true);
    assert.ok(payload.lease_id);
    assert.ok(payload.active_scopes.includes('solo://vault'));

    const lease = kernel.activeLease;
    const staged = kernel.capGate.stageProposal(lease.leaseId, {
      summary: 'Create research note',
      ops: [{ op: 'create', uri: 'solo://solo-local/Research/Finding.md', content: '# Verified Finding\nData.\n' }],
    });

    const appliedCalls = [];
    const fakeHost = {
      async handle(name, args) {
        appliedCalls.push({ name, args });
        return { ok: true, path: args.path };
      },
    };
    const emitted = [];
    const res = await resolveKernelProposal({
      kernel, host: fakeHost, proposalId: staged.proposalId, accept: true, emit: (e) => emitted.push(e),
    });
    assert.equal(res.status, 'accepted');
    assert.equal(appliedCalls.length, 1);
    assert.equal(appliedCalls[0].name, 'vault.apply');
    assert.equal(appliedCalls[0].args.path, 'Research/Finding.md');
    assert.equal(emitted[0].type, 'applied');

    // Reject path cleanly declines without touching host
    const staged2 = kernel.capGate.stageProposal(lease.leaseId, {
      summary: 'Discard draft',
      ops: [{ op: 'delete', uri: 'solo://solo-local/Temp.md' }],
    });
    const rej = await resolveKernelProposal({ kernel, host: fakeHost, proposalId: staged2.proposalId, accept: false });
    assert.equal(rej.status, 'rejected');
    assert.equal(appliedCalls.length, 1);
  } finally {
    kernel.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Stage 4A: Public Commons syncs & installs Ed25519-signed .integra packages over remote HTTP Blind Seed', async () => {
  const dirSeed = await makeTempDir('integra-s4-seed-');
  const dirA = await makeTempDir('integra-s4-nodeA-');
  const dirB = await makeTempDir('integra-s4-nodeB-');

  const seedCas = await new mesh.CasStore(path.join(dirSeed, 'cas')).open();
  const seedPeer = new mesh.BlindSeedPeer({ id: 'commons-mirror-1', cas: seedCas });
  const seedCommons = new mesh.CommonsCatalog();
  const server = mesh.createSeedHttpServer({ seedPeer, commons: seedCommons });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const seedUrl = `http://127.0.0.1:${port}`;

  const nodeA = await new IntegraKernel({ dataDir: dirA }).open();
  const nodeB = await new IntegraKernel({ dataDir: dirB }).open();
  try {
    const addedA = await nodeA.networks.addRemoteSeed(seedUrl);
    assert.equal(addedA.online, true);
    assert.equal(addedA.blind, true);

    const published = await nodeA.networks.publishPackage({
      targetScopeId: 'solo-local',
      kind: 'plan',
      title: 'Municipal Transit Audit Plan',
      files: { 'plan.json': Buffer.from(JSON.stringify({ title: 'Municipal Transit Audit Plan', nodes: [{ id: '1', title: 'Pull Q4 filings' }] }), 'utf8') },
      meta: { summary: 'Open-commons transit audit plan', tags: ['transit', 'audit'] },
      publishToCommons: true,
    });
    assert.ok(published.manifestHash);

    // Node B attaches the same remote HTTP Blind Seed mirror, syncs & installs the verified package!
    await nodeB.networks.addRemoteSeed(seedUrl);
    const synced = await nodeB.networks.syncCommonsFromSeeds();
    assert.equal(synced.synced, 1);
    assert.equal(synced.errors.length, 0);

    const hits = nodeB.commons.search({ query: 'transit', kind: 'plan' });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].manifestHash, published.manifestHash);

    const installed = await nodeB.networks.installFromCommons(published.manifestHash, { targetScopeId: 'solo-local' });
    assert.equal(installed.indexed.length, 1);

    const searchHits = nodeB.graph.search(nodeB.activeLease, { query: 'filings' });
    assert.ok(searchHits.length >= 1);
  } finally {
    nodeA.close();
    nodeB.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dirSeed, { recursive: true, force: true });
    await fs.rm(dirA, { recursive: true, force: true });
    await fs.rm(dirB, { recursive: true, force: true });
  }
});

test('Stage 4A: CollectiveAI signed peer cards, mesh dispatch sealed invariant, and Federated Forge LoRA CAS exchange', async () => {
  const dirA = await makeTempDir('integra-s4-collA-');
  const dirB = await makeTempDir('integra-s4-collB-');
  const nodeA = await new IntegraKernel({ dataDir: dirA }).open();
  const nodeB = await new IntegraKernel({ dataDir: dirB }).open();
  try {
    // 1. Signed Compute Capability Card exchange & tamper rejection
    const cardB = nodeB.collective.buildLocalCard({ specialists: ['red', 'blue'], slotsFree: 2 });
    const ingested = nodeA.collective.ingestPeerCard(cardB);
    assert.equal(ingested.peer_id, nodeB.identity.publicKey);
    assert.equal(nodeA.collective.listPeerCards().length, 1);
    assert.throws(() => nodeA.collective.ingestPeerCard({ ...cardB, slots_free: 99 }), /unsigned or tampered/);

    // 2. Live mesh dispatch requires Ring 1 session grant & strictly refuses sealed areas
    nodeA.collective.registerPeerHandler(nodeB.identity.publicKey, (reqEnv) =>
      nodeB.collective.handleIncomingTask(reqEnv, async (task) => ({ summary: `Verified on B: ${task.goal}` })));

    const lease = nodeA.activeLease;
    await assert.rejects(
      () => nodeA.collective.dispatchTask({
        leaseId: lease.leaseId,
        peerId: nodeB.identity.publicKey,
        task: { id: 't1', goal: 'Summarize public report', area_ids: ['general'] },
      }),
      /mesh|session/i,
    );

    nodeA.capGate.grantSessionMeshDispatch(lease.leaseId, true);
    const okRes = await nodeA.collective.dispatchTask({
      leaseId: lease.leaseId,
      peerId: nodeB.identity.publicKey,
      task: { id: 't1', goal: 'Summarize public report', area_ids: ['general'] },
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.output.summary, 'Verified on B: Summarize public report');

    // Hard Sealed Local-Only invariant: NEVER leaves the device even when mesh grant is ON!
    await assert.rejects(
      () => nodeA.collective.dispatchTask({
        leaseId: lease.leaseId,
        peerId: nodeB.identity.publicKey,
        task: { id: 't2', goal: 'Audit sealed ledger', area_ids: ['sealed-ops'] },
      }),
      (err) => err.code === 'SEALED_LOCAL_ONLY',
    );

    // 3. Federated Forge LoRA delta CAS publication & cross-peer verified fetch
    const fakeLora = Buffer.from('FAKE_SAFETENSORS_LORA_DELTA_WEIGHTS_V1', 'utf8');
    const publishedLora = await nodeA.collective.publishLoraDelta({
      targetScopeId: 'solo-local',
      specialist: 'red',
      baseModel: 'qwen3.5-4b',
      round: 3,
      deltaBytes: fakeLora,
      metrics: { grounding: 0.94 },
    });
    assert.equal(nodeA.collective.listLoraDeltas({ specialist: 'red' }).length, 1);

    // Node B ingests manifest & pulls encrypted chunks directly from Node A's CAS peer interface
    const manifestHash = nodeB.collective.ingestLoraManifest(publishedLora.manifest, 'global-1');
    const fetched = await nodeB.collective.fetchLoraDelta(manifestHash, {
      peers: [{
        id: nodeA.identity.publicKey,
        hasChunk: (h) => nodeA.cas.has(h),
        fetchChunk: (h) => nodeA.cas.getCipherChunk(h),
      }],
    });
    assert.deepEqual(fetched.deltaBytes, fakeLora);
    assert.equal(fetched.meta.round, 3);
    assert.equal(fetched.meta.metrics.grounding, 0.94);
  } finally {
    nodeA.close();
    nodeB.close();
    await fs.rm(dirA, { recursive: true, force: true });
    await fs.rm(dirB, { recursive: true, force: true });
  }
});
