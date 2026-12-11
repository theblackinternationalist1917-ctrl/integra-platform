'use strict';
/*
 * Stage 3 End-to-End Integration Tests:
 * - Universal Surface Adapters (Plan, Atlas, Curriculum, News Feed Set)
 * - Real Live HTTP Blind Encrypted Seed Peer & Public Commons Mirror (`commonsTransport.js`)
 * - CapGate 3-Button Session Domain Grants in `engineHostCalls.js` (zero repeat modal fatigue)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { IntegraKernel, mesh, surfaceAdapters } = require('../src/kernel');
const { createHostCalls } = require('../src/main/engineHostCalls');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `integra-s3-${prefix}-`));
}

test('Stage 3: Surface Adapters, Live HTTP Blind Seed & Public Commons Transport, and CapGate Session Grants', async () => {
  const dirA = tmpDir('a');
  const dirB = tmpDir('b');
  const dirSeed = tmpDir('seed');
  let server = null;
  try {
    // 1. Live HTTP Blind Encrypted Seed Peer + Public Commons Mirror (holds ZERO decryption keys!)
    const seedCas = await new mesh.CasStore(dirSeed).open();
    const seedPeer = new mesh.BlindSeedPeer({ id: 'seed-vps-1', cas: seedCas });
    const seedCommons = new mesh.CommonsCatalog();
    server = mesh.createSeedHttpServer({ seedPeer, commons: seedCommons });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const client = mesh.createHttpSeedClient(`http://127.0.0.1:${port}`);
    assert.equal((await client.health()).blind, true);

    // 2. Comrade A packs an Atlas via Universal Surface Adapter and pushes ciphertext chunks + signed
    //    manifest + signed Causal ACL log to the Blind Seed over real HTTP!
    const kernelA = await new IntegraKernel({ dataDir: dirA, dbPath: ':memory:' }).open();
    kernelA.networks.createNetworkScope({ id: 'global-commons', kind: 'global', title: 'Global Commons' });
    const { manifest: atlasManifest } = await surfaceAdapters.packSurface({
      cas: kernelA.cas, identity: kernelA.identity, kind: 'atlas',
      data: { id: 'ports-2026', title: 'Global Logistics Chokepoints', layers: [{ name: 'Ports', rows: [{ port: 'Rotterdam', volume: 14.8 }] }] },
      companions: { 'methodology.md': '# Methodology\nAIS maritime tracking verification.' },
      tags: ['logistics', 'osint'], originScope: 'global', publicCommons: true,
    });
    for (const f of atlasManifest.files) {
      for (const c of f.chunks) {
        const cipher = await kernelA.cas.getCipherChunk(c.cipherHash);
        await client.pushCipherChunk('global-commons', c.cipherHash, cipher);
      }
    }
    await client.pushManifest('global-commons', atlasManifest, { publicCommons: true });
    await client.pushAclLog('global-commons', kernelA.topology.getScope('global-commons').acl.exportLog());

    // 3. Comrade B (offline solo setup) queries Public Commons over HTTP, pulls verified chunks,
    //    and unpacks the identical Atlas + companion methodology note!
    const kernelB = await new IntegraKernel({ dataDir: dirB, dbPath: ':memory:' }).open();
    const catalog = await client.fetchCommonsCatalog('Logistics');
    assert.equal(catalog.packages.length, 1);
    const pulled = await surfaceAdapters.unpackSurface(catalog.packages[0].manifest, kernelB.cas, {
      peers: [client.asFetchPeer()],
    });
    assert.equal(pulled.kind, 'atlas');
    assert.equal(pulled.data.layers[0].rows[0].port, 'Rotterdam');
    assert.ok(pulled.companions['methodology.md'].toString('utf8').includes('AIS maritime'));

    // Signed Causal ACL log bootstraps cleanly from Blind Seed for Organic Centralism survival!
    const aclDump = await client.pullAclLog('global-commons');
    assert.ok(aclDump.entries.length >= 1);

    // 4. CapGate 3-button Session Domain Grant eliminates repeated native OS modal fatigue!
    let dialogCalls = 0;
    const fakeVault = { isOpen: true, root: dirA, generation: 1 };
    const hostCalls = createHostCalls({
      live: { generation: 1, session: 's1', root: dirA, chatId: 'c1', currentTask: null },
      vault: fakeVault, host: {}, tasks: {}, conversations: {}, planning: {}, workflowStore: {},
      instructions: {}, memory: {}, hostCalls: {}, skillTrust: {}, approvals: new Map(),
      emit: () => {}, setTimeout, getWindow: () => null, kernel: kernelA,
      dialog: {
        showMessageBox: async (_w, opts) => {
          dialogCalls += 1;
          assert.equal(opts.buttons.length, 3);
          assert.ok(opts.buttons[2].includes('sec.gov'));
          return { response: 2 }; // User clicks "Allow sec.gov for session"
        },
      },
    });
    const handle = hostCalls.handlerFor({ root: dirA, generation: 1 }, 1);
    const first = await handle({ session_id: 's1', call_id: 'p1', name: 'permission.request', arguments: { url: 'https://sec.gov/edgar/10k', reason: 'Verify filing' } });
    assert.equal(first.approved, true);
    assert.equal(dialogCalls, 1);

    const second = await handle({ session_id: 's1', call_id: 'p2', name: 'permission.request', arguments: { url: 'https://www.sec.gov/edgar/10q', reason: 'Check Q2' } });
    assert.equal(second.approved, true);
    assert.equal(second.sessionGranted, true);
    assert.equal(dialogCalls, 1); // ZERO second modal!

    kernelA.close();
    kernelB.close();
  } finally {
    if (server) await new Promise((r) => server.close(r));
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
    fs.rmSync(dirSeed, { recursive: true, force: true });
  }
});

test('Organic Centralism: Any standalone network seamlessly fuses as a subnet, mirrors parent, guards cycles, and detaches cleanly', async () => {
  const id = mesh.generateIdentity();
  const topo = new mesh.FractalTopology(id);
  topo.createScope({ id: 'net-a', kind: 'global', title: 'International Federation' });
  topo.createScope({ id: 'net-b', kind: 'global', title: 'Labor Research Cell' });

  // Seamless fuse: standalone net-b becomes a subnet of net-a and automatically mirrors net-a!
  topo.fuseAsSubnet('net-b', 'net-a');
  assert.equal(topo.getScope('net-b').parentGlobalId, 'net-a');
  assert.ok(topo.getScope('net-b').mirroredGlobals.has('net-a'));

  // Cycle guard: net-a cannot fuse into its own subnet net-b, nor into itself.
  assert.throws(() => topo.fuseAsSubnet('net-a', 'net-b'), /own subnets/);
  assert.throws(() => topo.fuseAsSubnet('net-a', 'net-a'), /into itself/);

  // Seamless detach back to standalone top-level network.
  topo.fuseAsSubnet('net-b', null);
  assert.equal(topo.getScope('net-b').parentGlobalId, null);
  assert.equal(topo.getScope('net-b').kind, 'global');
});
