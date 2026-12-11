'use strict';
/*
 * Comprehensive verification suite for Integra's Clean-Slate Kernels (JS side):
 * - Kernel 1: Encrypted CAS + Parallel Multi-Peer Fetch + Blind Seed Peer + CausalACL
 *             Per-Area Key Rotation + Organic-Centralist Global Network Restart + Universal
 *             .integra Package Portability (Solo <-> Subnet <-> Global <-> Public Commons).
 * - Kernel 2: Unified WorkspaceGraph (node:sqlite FTS5 + .md/.csv/.xlsx/Plan/Atlas/PDF
 *             extractors + Sealed RAM-only isolation + Ephemeral `buf://` slicing).
 * - Kernel 3: CapGate Three-Ring CapabilityLease + Session Domain/Mesh Grants + Proposal Review.
 * - Kernel 4 (Main): Zero-Trust Integra Studio Sandbox + Live Read-Only Bindings + Diagnostics
 *             + Audited Plugin Promotion + Simultaneous Red & Blue Multi-LoRA Registry.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { zipSync } = require('fflate');
const { IntegraKernel, mesh } = require('../src/kernel');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `integra-kernel-${prefix}-`));
}

test('Kernel 1: Encrypted CAS, Parallel Multi-Peer Fetch & Blind Seed Peer', async () => {
  const d1 = tmpDir('cas1');
  const d2 = tmpDir('cas2');
  const dSeed = tmpDir('seed');
  try {
    const casA = await new mesh.CasStore(d1, { chunkSize: 16 * 1024 }).open();
    const casSeed = await new mesh.CasStore(dSeed, { chunkSize: 16 * 1024 }).open();
    const casB = await new mesh.CasStore(d2, { chunkSize: 16 * 1024 }).open();
    const seed = new mesh.BlindSeedPeer({ id: 'blind-vps', cas: casSeed, quotaBytesPerScope: 2 * 1024 * 1024 });

    // Multi-chunk 70 KB payload (5 encrypted chunks).
    const payload = Buffer.alloc(70 * 1024, 0x42);
    payload.write('MARXIST_RESEARCH_DOSSIER_HEADER', 0);
    const desc = await casA.putBytes(payload, { aadPrefix: 'drop:audit' });
    assert.equal(desc.chunks.length, 5);

    // Upload encrypted chunks to Blind Seed Peer (seed has ZERO decryption keys!).
    for (const c of desc.chunks) {
      const cipher = await casA.getCipherChunk(c.cipherHash);
      await seed.storeCipherChunk('global-intl', cipher, c.cipherHash);
    }

    // Parallel fetch across one failing peer + the blind seed peer.
    const flakeyPeer = { id: 'offline-laptop', hasChunk: async () => true, fetchChunk: async () => { throw new Error('dropped'); } };
    const fetchRes = await casB.fetchFromPeers(desc.chunks, [flakeyPeer, seed.asFetchPeer()], { concurrency: 3 });
    assert.equal(fetchRes.fetched, 5);

    const recovered = await casB.getBytes(desc);
    assert.deepEqual(recovered, payload);
  } finally {
    fs.rmSync(d1, { recursive: true, force: true });
    fs.rmSync(d2, { recursive: true, force: true });
    fs.rmSync(dSeed, { recursive: true, force: true });
  }
});

test('Kernel 1: CausalACL Per-Area Key Rotation & Organic Centralism Global Restart', async () => {
  const founder = mesh.generateIdentity();
  const stewardA = mesh.generateIdentity();
  const memberB = mesh.generateIdentity();

  const topoFounder = new mesh.FractalTopology(founder);
  const globalNet = topoFounder.createScope({
    id: 'global-core', kind: 'global', title: 'International Commons',
    initialStewards: [stewardA.publicKey],
  });
  globalNet.acl.append('grant', { subject: memberB.publicKey, role: 'write' }, founder);

  // Per-Area sealed key creation + revocation of memberB rotates ONLY that area's epoch.
  const { areaKey: key1 } = globalNet.acl.createAreaWithKey(
    'sealed-ops', { [stewardA.publicKey]: 'write', [memberB.publicKey]: 'read' }, founder,
  );
  assert.deepEqual(globalNet.acl.unwrapAreaKey('sealed-ops', memberB).key, key1);

  const { areaKey: key2, epoch } = globalNet.acl.revokeFromAreaAndRotate('sealed-ops', [memberB.publicKey], founder);
  assert.equal(epoch, 2);
  assert.notDeepEqual(key2, key1);
  assert.equal(globalNet.acl.canRead(memberB.publicKey, 'sealed-ops'), false);
  assert.equal(globalNet.acl.canRead(memberB.publicKey), true); // General area unaffected!
  assert.throws(() => globalNet.acl.unwrapAreaKey('sealed-ops', memberB));
  assert.deepEqual(globalNet.acl.unwrapAreaKey('sealed-ops', stewardA).key, key2);

  // Subnet mirrors Global Network; then simulate total loss of founder & Global Network nodes!
  const subnet = topoFounder.createScope({
    id: 'subnet-osint', kind: 'subnet', title: 'OSINT Working Group',
    parentGlobalId: 'global-core', initialStewards: [stewardA.publicKey],
  });
  assert.ok(subnet.mirroredGlobals.has('global-core'));

  // Surviving stewardA restarts the Global Network cleanly from the subnet mirror!
  const topoSurvivor = new mesh.FractalTopology(stewardA);
  const survivorSub = topoSurvivor.createScope({
    id: 'subnet-osint', kind: 'subnet', title: 'OSINT Working Group', parentGlobalId: 'global-core',
  });
  survivorSub.mirroredGlobals.set('global-core', subnet.mirroredGlobals.get('global-core'));
  const restarted = topoSurvivor.restartGlobalFromMirror('subnet-osint', 'global-core', {
    continuationId: 'cont-2026-01', reason: 'original seed nodes disappeared',
  });
  assert.equal(restarted.acl.state.rootEpoch, 2);
  assert.equal(restarted.acl.roleOf(stewardA.publicKey), 'admin');

  // Consolidated Calls authenticate against the exact same Subnet/Global ACL!
  const callRoom = topoSurvivor.openCall('global-core', 'plenary-01');
  assert.equal(callRoom.callId, 'plenary-01');
});

test('Kernel 1+2+3: Universal .integra Packages, SQLite FTS5 Search, Sealed Isolation & Ephemeral buf://', async () => {
  const dir = tmpDir('full');
  try {
    const kernel = await new IntegraKernel({ dataDir: dir, dbPath: ':memory:' }).open();

    // Create ONE universal Plan package -> export offline .integra archive -> register in Public Commons -> mount into Graph!
    const planJson = JSON.stringify({
      title: 'Capital Vol 1 Study & Municipal Audit',
      branches: [{ title: 'Phase 1', goals: [{ title: 'Audit transit bonds', done: false, detail: 'Check municipal bond prospectus 2026' }] }],
    });
    const { manifest } = await mesh.createPackage({
      cas: kernel.cas, identity: kernel.identity, kind: 'plan', title: 'Municipal Audit Plan',
      files: { 'plan.json': planJson, 'notes.md': '# Transit Notes\nSee [[Bond Prospectus]] for municipal debt yields.' },
      meta: { tags: ['plan', 'municipal', 'study'], summary: 'Portable solo/network audit plan' },
    });
    const archive = await mesh.exportArchive(manifest, kernel.cas);
    const reimported = await mesh.importArchive(archive, kernel.cas);
    assert.equal(reimported.manifest.title, 'Municipal Audit Plan');

    kernel.commons.register(manifest, 'https://commons.example/catalog');
    assert.equal(kernel.commons.search({ query: 'municipal', kind: 'plan' }).length, 1);

    await kernel.mountPackageIntoGraph(manifest, { scope: 'solo', scopeId: 'solo-local', areaId: 'general' });

    // Also index an XLSX spreadsheet + a SEALED note!
    const xlsxBytes = Buffer.from(zipSync({
      'xl/sharedStrings.xml': Buffer.from('<sst><si><t>Department</t></si><si><t>Transit Subsidy</t></si></sst>'),
      'xl/worksheets/sheet1.xml': Buffer.from('<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row><row><c><v>2026</v></c><c><v>48200000</v></c></row></sheetData></worksheet>'),
    }));
    await kernel.graph.indexItem({ uri: 'solo://solo-local/budget.xlsx', areaId: 'general', kind: 'file', bytes: xlsxBytes });
    await kernel.graph.indexItem({
      uri: 'solo://solo-local/sealed-security/keys.md', areaId: 'sealed-security', kind: 'note',
      bytes: '# Top Secret\nSecret contact passphrase omega-9912',
    });

    // Lease WITHOUT sealed areas: finds Plan + XLSX seamlessly, NEVER leaks sealed-security!
    const lease = kernel.capGate.mintLease({
      actor: 'local-agent', userReadScopes: ['solo://solo-local'], aclReadableAreas: ['general', 'sealed-security'],
      allowSealedAreas: false, writeScopes: ['solo://solo-local'],
    });
    const planHits = kernel.graph.search(lease, { query: 'municipal bond prospectus' });
    assert.ok(planHits.length >= 1);
    const xlsxHits = kernel.graph.search(lease, { query: 'Transit Subsidy 48200000' });
    assert.equal(xlsxHits[0].uri, 'solo://solo-local/budget.xlsx');
    assert.equal(kernel.graph.search(lease, { query: '48200000' }).length, 1);
    const leaked = kernel.graph.search(lease, { query: 'omega-9912' });
    assert.equal(leaked.length, 0);
    assert.throws(() => kernel.graph.read(lease, { uri: 'solo://solo-local/sealed-security/keys.md' }));

    // Ephemeral Context Slicing (`buf://`) triggers on large documents automatically!
    const huge = Array.from({ length: 400 }, (_, i) => `Line ${i + 1}: Surplus value empirical ledger row ${i}`).join('\n');
    await kernel.graph.indexItem({ uri: 'solo://solo-local/big.md', areaId: 'general', kind: 'note', bytes: huge });
    const sliced = kernel.graph.read(lease, { uri: 'solo://solo-local/big.md', maxChars: 1200 });
    assert.equal(sliced.truncated, true);
    assert.ok(sliced.bufUri.startsWith('buf://'));
    const tail = kernel.graph.read(lease, { uri: sliced.bufUri, startLine: 395, endLine: 400 });
    assert.ok(tail.content.includes('Line 400:'));

    // Ring 1 Session Domain Grant & Ring 2 Proposal Review
    assert.throws(() => kernel.capGate.assertCanFetchUrl(lease.leaseId, 'https://sec.gov/edgar'), /allowlist/);
    kernel.capGate.grantSessionDomain(lease.leaseId, 'sec.gov');
    assert.equal(kernel.capGate.assertCanFetchUrl(lease.leaseId, 'https://www.sec.gov/edgar'), true);

    const prop = kernel.capGate.stageProposal(lease.leaseId, {
      summary: 'Update audit summary', ops: [{ op: 'create', uri: 'solo://solo-local/summary.md', content: '# Done' }],
    });
    const applied = await kernel.capGate.approveAndApply(prop.proposalId, async (op) => ({ undoUri: op.uri }));
    assert.equal(applied.appliedCount, 1);

    kernel.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Kernel 4: Zero-Trust Studio Sandbox & Simultaneous Red + Blue Multi-LoRA Registry', async () => {
  const dir = tmpDir('studio');
  try {
    const kernel = await new IntegraKernel({
      dataDir: dir, dbPath: ':memory:',
      hardwareOverride: { totalMemBytes: 8 * (1024 ** 3), platform: 'darwin', cpus: 8, hasDiscreteGpu: false },
    }).open();

    // Index CSV data & bind read-only into Zero-Trust Studio live widget!
    await kernel.graph.indexItem({
      uri: 'solo://solo-local/rates.csv', areaId: 'general', kind: 'file',
      bytes: 'year,profit_rate\n2022,14.2\n2024,11.8\n2026,10.9\n',
    });
    const lease = kernel.capGate.mintLease({
      actor: 'local-agent', userReadScopes: ['solo://solo-local'], aclReadableAreas: ['general'],
    });
    const rendered = kernel.studio.emit(lease, {
      widgetId: 'trpf-chart', title: 'TRPF Animator',
      html: '<svg id="chart"></svg>',
      js: 'Studio.log("Loaded rows", Studio.data.rates.uri);',
      bindings: [{ name: 'rates', uri: 'solo://solo-local/rates.csv' }],
    });
    assert.equal(rendered.status, 'rendered');
    assert.deepEqual(rendered.boundKeys, ['rates']);

    const proto = kernel.studio.serveProtocolResponse('trpf-chart');
    assert.equal(proto.status, 200);
    assert.ok(proto.headers['Content-Security-Policy'].includes("connect-src 'none'"));
    assert.ok(proto.body.includes('profit_rate'));

    // Self-repair error diagnostics capture & audited plugin promotion (blocks host process permission!)
    kernel.studio.recordDiagnostic('trpf-chart', 'error', { message: 'ReferenceError: x is not defined', line: 4 });
    assert.equal(kernel.studio.getDiagnostics('trpf-chart').errors.length, 1);
    assert.throws(() => kernel.studio.preparePluginPromotion('trpf-chart', { pluginId: 'trpf-viz', permissions: ['process'] }));
    const promo = kernel.studio.preparePluginPromotion('trpf-chart', { pluginId: 'trpf-viz', permissions: ['vault.read'] });
    assert.equal(promo.manifest.main, null); // Strictly renderer-only!
    assert.equal(promo.requiresExplicitApproval, true);

    // Export Studio Widget as universal `.integra` package!
    const pkg = await kernel.studio.exportAsPackage('trpf-chart', { cas: kernel.cas, identity: kernel.identity });
    assert.equal(pkg.manifest.kind, 'widget');

    // Simultaneous Red + Blue Multi-LoRA on 8 GB M1 Mac!
    const baseFile = path.join(dir, 'qwen3.5-4b-base.gguf');
    const redLora = path.join(dir, 'red-v1.gguf');
    const blueLora = path.join(dir, 'blue-v1.gguf');
    fs.writeFileSync(baseFile, 'BASE_GGUF_STUB');
    fs.writeFileSync(redLora, 'RED_LORA_STUB');
    fs.writeFileSync(blueLora, 'BLUE_LORA_STUB');

    const base = kernel.models.registerModel({ id: 'qwen3.5-4b-base', filePath: baseFile, minMemoryGb: 8 });
    assert.equal(base.compatible, true); // 8 GB M1 unlocked!
    kernel.models.registerAdapter({ id: 'red', filePath: redLora, baseModelId: 'qwen3.5-4b-base', thinkingBudget: 320, surfaces: ['research', 'osint'] });
    kernel.models.registerAdapter({ id: 'blue', filePath: blueLora, baseModelId: 'qwen3.5-4b-base', thinkingBudget: 160, surfaces: ['plans', 'curricula'] });

    const srv = kernel.models.buildServerArgs('qwen3.5-4b-base', { lanRpcPeers: ['192.168.1.50:50052', '8.8.8.8:50052'] });
    assert.ok(srv.args.includes('--lora-init-without-apply'));
    assert.equal(srv.parallelSlots, 3); // Slot 0 base + Slot 1 Red + Slot 2 Blue!
    assert.ok(srv.args.includes('192.168.1.50:50052')); // LAN allowed
    assert.ok(!srv.args.includes('8.8.8.8:50052'));     // WAN RPC blocked!

    const redReq = kernel.models.requestOptionsFor('red');
    const blueReq = kernel.models.requestOptionsFor('blue');
    assert.deepEqual(redReq.lora, [{ id: 0, scale: 1.0 }]);
    assert.deepEqual(blueReq.lora, [{ id: 1, scale: 1.0 }]);
    assert.notEqual(redReq.slotId, blueReq.slotId); // Strict KV-cache slot isolation!
    assert.equal(redReq.thinkingBudget, 320);

    kernel.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Vault graph indexing reuses unchanged files and sees only the current vault', async () => {
  const { Vault } = require('../src/main/vault');
  const dir = tmpDir('vault-sync');
  const root = path.join(dir, 'vault');
  const second = path.join(dir, 'second');
  fs.mkdirSync(path.join(root, 'notes'), { recursive: true });
  fs.mkdirSync(second);
  const note = path.join(root, 'notes', 'sample.md');
  const removed = path.join(root, 'remove.md');
  fs.writeFileSync(note, 'Initialneedle');
  fs.writeFileSync(removed, 'Deleteneedle');
  const kernel = await new IntegraKernel({ dataDir: path.join(dir, 'data') }).open();
  const vault = new Vault();
  try {
    await vault.open(root);
    let reads = 0;
    const read = vault.readBytes.bind(vault);
    vault.readBytes = async (...args) => { reads++; return read(...args); };
    const sync = () => kernel.vaultSync.syncVault(vault);
    const search = query => kernel.graph.search(kernel.activeLease, { query });
    const [first, overlapping] = await Promise.all([sync(), sync()]);
    assert.equal(first.indexed, 2);
    assert.equal(overlapping.indexed, 2);
    assert.equal(reads, 2);
    assert.equal(search('Initialneedle').length, 1);
    const peer = kernel.capGate.mintLease({ actor: 'peer-agent' });
    assert.equal(kernel.graph.search(peer, { query: 'Initialneedle' }).length, 0);
    assert.equal(kernel.graph.plainDb.prepare('SELECT count(*) AS count FROM documents').get().count, 0);

    fs.writeFileSync(note, 'Updatedneedle in a longer note');
    fs.unlinkSync(removed);
    assert.equal((await sync()).indexed, 1);
    assert.equal(reads, 3);
    assert.equal((await sync()).indexed, 0);
    assert.equal(reads, 3);
    assert.equal(search('Updatedneedle').length, 1);
    assert.equal(search('Deleteneedle').length, 0);
    assert.equal(kernel.vaultSync.indexedCount, 1);

    await vault.open(second);
    assert.equal(search('Updatedneedle').length, 0);
    assert.equal((await sync()).indexed, 0);
  } finally {
    await vault.close();
    kernel.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Stage 2: VaultSync, Browser Clips, Network/Subnet Commons Bridge, HostCalls & Custom GGUF Install', async () => {
  const dir = tmpDir('stage2');
  const { localModels } = require('../src/main/localModels');
  try {
    const kernel = await new IntegraKernel({ dataDir: dir, dbPath: ':memory:' }).open();

    // 1. Storage-seam VaultSync indexes .md, .csv, .plan.json & isolates sealed-* in RAM SQLite!
    const fakeFiles = {
      'notes/theory.md': Buffer.from('# Value Form\nSurplus value analysis across sectors.'),
      'plans/study.plan.json': Buffer.from(JSON.stringify({ title: 'Study Plan', branches: [{ title: 'Week 1', goals: [{ title: 'Read Ch 1', done: false }] }] })),
      'sealed-ops/contacts.md': Buffer.from('# Sealed\nPassphrase zeta-7741'),
    };
    const fakeVault = {
      isOpen: true,
      tree: async () => Object.keys(fakeFiles).map((p) => ({ kind: 'file', path: p })),
      readBytes: async (rel) => fakeFiles[rel],
    };
    const synced = await kernel.vaultSync.syncVault(fakeVault);
    assert.equal(synced.indexed, 3);

    // 2. Browser Clip captures web page into signed CAS package & indexes immediately for OSINT!
    const clip = await kernel.vaultSync.captureBrowserClip({
      url: 'https://sec.gov/edgar/filing-2026', title: 'Transit Corp 10-K',
      text: 'Operating margin fell from 14% to 10.2% in FY2026.', tags: ['osint'],
    });
    assert.equal(clip.manifest.kind, 'browser_clip');

    // 3. Global Network + Working-Group Subnet + Peer Drop Inbox + Public Commons install into Solo!
    const g = kernel.networks.createNetworkScope({ id: 'global-prog', kind: 'global', title: 'Global Federation' });
    assert.equal(g.kind, 'global');
    const sub = kernel.networks.createNetworkScope({
      id: 'sub-econ', kind: 'subnet', title: 'Economic Research Cell', parentGlobalId: 'global-prog',
    });
    assert.equal(sub.parentGlobalId, 'global-prog');

    const pub = await kernel.networks.publishPackage({
      targetScopeId: 'sub-econ', kind: 'curriculum', title: 'Political Economy 101',
      files: { 'curriculum.json': JSON.stringify({ title: 'Political Economy 101', lessons: [{ title: 'Lesson 1: Commodity', body: 'Use-value and exchange-value.' }] }) },
      meta: { tags: ['education', 'marx'] }, publishToCommons: true,
    });
    assert.equal(kernel.networks.listInbox('sub-econ').length, 1);
    const installed = await kernel.networks.installFromCommons(pub.manifestHash, { targetScopeId: 'solo-local' });
    assert.equal(installed.manifest.title, 'Political Economy 101');

    // 4. Engine HostCalls enforce Ring 0 Read Scopes + Ring 1 non-blocking Session Grants!
    const events = [];
    const hc = kernel.hostCalls({ onStudioEvent: (e) => events.push(e) });
    const hits = await hc['kernel.ws_search']({ query: 'Operating margin 10.2%' });
    assert.ok(hits.hits.length >= 1);
    assert.equal((await hc['kernel.ws_search']({ query: 'zeta-7741' })).hits.length, 0); // Sealed isolated!

    const urlCheck = await hc['kernel.check_url']({ url: 'https://sec.gov/filing' });
    assert.equal(urlCheck.allowed, false);
    assert.equal(urlCheck.needsSessionGrant, true);
    kernel.capGate.grantSessionDomain(kernel.activeLease.leaseId, 'sec.gov');
    assert.equal((await hc['kernel.check_url']({ url: 'https://sec.gov/filing' })).allowed, true);

    await hc['kernel.studio_emit']({ widgetId: 'live-1', title: 'Margin Plot', html: '<svg></svg>' });
    assert.equal(events.length, 1);

    // 5. Settings -> AI -> Local models installs custom .gguf (e.g. Red or Blue) identically to catalog models!
    const lm = localModels(path.join(dir, 'user-data'));
    const ggufSrc = path.join(dir, 'Red-4B-Q4_K_M.gguf');
    fs.writeFileSync(ggufSrc, 'GGUF_CUSTOM_MODEL_BYTES');
    const imp = await lm.importLocal(ggufSrc, { name: 'Red 4B' });
    assert.equal(imp.installed, true);
    const listed = await lm.list();
    assert.ok(listed.models.some((m) => m.id === imp.id && m.state === 'installed' && m.custom === true));
    assert.ok(lm.pathOf(imp.id));
    await lm.remove(imp.id);
    assert.equal(lm.pathOf(imp.id), null);

    kernel.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
