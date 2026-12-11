'use strict';
// Recovery operations target a registered vault, never a renderer-supplied filesystem root.
const Y = require('yjs');
const recovery = require('./discontinuity');
const copies = require('./recoveryCopies');
const areaSeal = require('./areaSeal');
const { openNote } = require('./checkpointSeal');
const { policyId } = require('./permissions');
const { validateRoots } = require('./rosterPermissions');
const ID = /^[0-9a-f]{32}$/, HASH = /^[0-9a-f]{64}$/;

async function scope(service, id) {
  if (typeof id !== 'string' || !ID.test(id)) throw new Error('Choose a registered shared vault');
  const live = service.open.get(id);
  const { vaults } = await service.registry.read();
  const entry = vaults[id], shared = live?.shared;
  if (!entry || !shared || service.open.get(id) !== live || service.closing || shared.stopping
    || entry.root !== shared.root || service.paused.has(id)) throw new Error('This shared vault is not running on this computer');
  if (shared.disabled === 'removed') throw new Error('This device was removed from the vault');
  const problem = await service.registry.problem(entry);
  if (problem) throw new Error(problem);
  const epoch = shared.epoch, cont = shared.continuation, policy = shared.permissions.hash;
  const check = () => {
    if (service.closing || shared.stopping || service.open.get(id) !== live || shared.disabled
      || shared.root !== entry.root || shared.epoch !== epoch || shared.continuation !== cont
      || shared.permissions.hash !== policy || service.paused.has(id)) throw new Error('The recovery target changed; refresh recovery details');
  };
  check();
  return { shared, check };
}
function coordinator(shared) {
  if (!shared.adminSecretKey || !shared.permissions.isCreator) throw new Error('Only the vault’s creator can choose a continuation');
}
function verified(shared) {
  const state = shared.continuity();
  if (!state.verified) throw new Error('Normal synchronization has not established a discontinuity');
  return state;
}

async function state(service, id) {
  const { shared, check } = await scope(service, id);
  const verdict = shared.continuity();
  const canChoose = Boolean(shared.adminSecretKey && shared.permissions.isCreator);
  const incident = await recovery.loadIncident(shared); check();
  const reports = canChoose && incident ? await recovery.candidates(shared) : []; check();
  const rows = canChoose && incident ? await copies.load(shared, incident.id) : []; check();
  if (canChoose && incident?.state === 'open') for (const peer of shared.peers) if (!rows.some(([,r]) => r.device === peer.device)) peer.requestCopy?.(incident.id);
  // Peer reports are claims. Only the policy signatures and locally checked bytes establish a copy.
  return { id, ...verdict, copies: copies.summaries(shared, rows), continuation: shared.continuation, canChoose,
    incident: incident ? { id: incident.id, state: incident.state, kind: incident.kind } : null,
    candidates: reports.map(c => ({ device: c.device, alias: c.alias, policy: c.policy,
      notes: c.notes, documents: c.documents, at: c.at, remote: c.remote === true, verified: false })),
    policies: canChoose ? [...shared.permissions.heads].map(([hash, head]) => ({ id: hash,
      author: head.author, checkpoint: head.cut.index.hash, notes: Object.keys(head.cut.docs).length,
      generation: shared.continuation, verifiedSignature: true })) : [],
  };
}
async function capture(service, id) {
  const { shared, check } = await scope(service, id), verdict = verified(shared);
  const incident = await recovery.openIncident(shared, verdict); check();
  await recovery.captureCandidate(shared, incident.id, { reason: verdict.kind }); check();
  await copies.capture(shared, incident.id); check();
  for (const peer of shared.peers) peer.requestCopy?.(incident.id);
  for (const report of [...shared.reunionReports.values()].slice(0, 31)) {
    await recovery.capturePeerCandidate(shared, incident.id, report); check();
  }
  service.emit('changed', id);
  return state(service, id);
}

async function checkCopy(shared, packet, check) {
  const cut = packet.heads[0].cut;
  const refs = [cut.index, ...Object.values(cut.docs)];
  await shared.runtime.fetchNamed(refs.map(ref => ref.hash)); check();
  for (let index = 0; index < refs.length; index++) {
    const ref = refs[index], bytes = await shared.runtime.checkpoints.get(ref.hash); check();
    if (!bytes || bytes.length !== ref.size || bytes.length > (shared.docLimit || 32 * 1024 * 1024)) throw new Error('The selected recovery checkpoint is missing or damaged');
    const doc = new Y.Doc();
    try {
      if (index > 0 && areaSeal.peek(bytes)) continue; // an area's body: sealed, checked by its readers when they open it
      Y.applyUpdate(doc, bytes);
      if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error('The selected recovery checkpoint is incomplete');
      if (index === 0) validateRoots(doc);
    } finally { doc.destroy(); }
  }
}
async function choose(service, id, request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)
    || Object.keys(request).length !== 2 || !recovery.INCIDENT.test(request.incident) || !(HASH.test(request.policy) !== HASH.test(request.copy))) throw new Error('Choose a recovery incident and verified checkpoint');
  const { shared, check } = await scope(service, id); coordinator(shared); verified(shared);
  if (shared.authorityConflict?.length) throw new Error('Resolve the conflicting vault-key authority before choosing a data continuation');
  const incident = await recovery.loadIncident(shared); check();
  if (!incident || incident.id !== request.incident || incident.state !== 'open') throw new Error('That recovery incident is no longer open');
  const head = request.policy ? shared.permissions.heads.get(request.policy) : null;
  if (request.policy && (!head || policyId(head) !== request.policy)) throw new Error('That recovery checkpoint is no longer a candidate');
  const packet = request.copy ? await copies.selectedPacket(shared, incident.id, request.copy, check) : { roles: shared.permissions.roles, heads: [head] };
  check();
  await checkCopy(shared, packet, check);
  const current = await scope(service, id); check();
  if (current.shared !== shared) throw new Error('The recovery target changed');
  coordinator(shared); verified(shared);
  const record = recovery.makeContinuation({ shared, incident: incident.id, packet,
    retired: [...shared.permissions.heads.keys()].filter(hash => !packet.heads.some(h => policyId(h) === hash)) });
  await recovery.adoptContinuation(shared, record, { guard: check });
  // The switch intentionally changes policy and generation; only the service instance must survive.
  if (service.open.get(id)?.shared !== shared || service.closing) throw new Error('The recovery target changed');
  await shared.runtime.activate();
  if (service.open.get(id)?.shared !== shared || !shared.permissions.ready) throw new Error('Recovery is still waiting for verified activation');
  await recovery.resolveIncident(shared, { by: shared.device.publicKey.toString('hex') });
  service.emit('changed', id);
  return state(service, id);
}
async function inspect(service, id, policy) {
  if (typeof policy !== 'string' || !HASH.test(policy)) throw new Error('Choose a verified checkpoint');
  const { shared, check } = await scope(service, id); coordinator(shared);
  let head = shared.permissions.heads.get(policy);
  if (!head && shared.incident) { const rows = await copies.load(shared, shared.incident.id); check(); const copy = rows.find(([id]) => id === policy)?.[1]; if (copy) { const packet = await copies.selectedPacket(shared, shared.incident.id, policy, check); head = packet.heads[0]; } }
  if (!head) throw new Error('That recovery checkpoint is no longer a candidate');
  await checkCopy(shared, { roles: shared.permissions.roles, heads: [head] }, check);
  const index = new Y.Doc(), notes = [];
  try {
    Y.applyUpdate(index, await shared.runtime.checkpoints.get(head.cut.index.hash)); check();
    for (const [docId, entry] of index.getMap('files')) {
      if (notes.length >= 20 || !head.cut.docs[docId]) continue;
      const doc = new Y.Doc();
      try { const plain = openNote(shared, shared.docs, docId, await shared.runtime.checkpoints.get(head.cut.docs[docId].hash)); check();
        if (!plain) continue; // sealed for a folder this device cannot read
        Y.applyUpdate(doc, plain);
        notes.push({ path: String(entry.path || docId), text: doc.getText('body').toString().slice(0, 4000) });
      } finally { doc.destroy(); }
    }
    return { policy, checkpoint: head.cut.index.hash, notes, noteCount: Object.keys(head.cut.docs).length,
      chat: index.getMap('chat').size, comments: index.getMap('comments').size,
      boards: index.getMap('plans').size, groups: index.getMap('groups').size };
  } finally { index.destroy(); }
}
async function archive(service, id) {
  const { shared, check } = await scope(service, id); coordinator(shared);
  return require('./recoveryArchive').recoveryArchive(shared, check);
}
module.exports = { state, capture, choose, inspect, archive };
