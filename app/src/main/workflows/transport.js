'use strict';
const { MAX_PACKET, hash, HASH } = require('./crypto');
const MAX_IDS = 128;
const canRead = (peer, record) => record.kind !== 'content' || (record.course?.version || 1) <= (peer.courseFormat || 3);
// Runs only after the existing connection authentication and permission checkpoint handshake.
// Receipts are carried verbatim, never inside signedState's original-device envelope.
async function receiveWorkflow(peer, header, payload) {
  const runtime = peer.shared.workflows;
  if (!runtime || peer.workflowVersion !== 1 || header.version !== 1 || !peer.policy.ready) throw new Error('Incompatible workflow transport');
  if (header.policy !== peer.shared.permissions.hash) return;
  if (payload.length > MAX_PACKET) throw new Error('Workflow frame too large');
  let value; try { value = JSON.parse(payload.toString('utf8')); } catch { throw new Error('Invalid workflow frame'); }
  const ids = () => {
    if (!Array.isArray(value.ids) || value.ids.length > MAX_IDS || value.ids.some(h => !HASH.test(h))) throw new Error('Invalid workflow digest');
    return value.ids;
  };
  if (header.op === 'digest') {
    const missing = ids().filter(id => !runtime.storage.data.records[id]);
    if (missing.length) peer.sendWorkflow('want', { ids: missing });
  } else if (header.op === 'want') {
    const records = ids().map(id => runtime.storage.data.records[id]).filter(r => r && canRead(peer, r));
    records.sort((a, b) => priority(a) - priority(b));
    for (const record of records) peer.sendWorkflow('record', record);
  } else if (header.op === 'record') {
    if (!runtime.checkpoint && !['checkpoint', 'fence'].includes(value.kind)) throw new Error('Workflow upgrade checkpoint required');
    await runtime.receive(value);
  } else throw new Error('Unknown workflow operation');
}
const priority = r => r.kind === 'checkpoint' || r.kind === 'fence' ? 0 : r.kind === 'manifest' ? 1 : r.kind === 'content' || r.kind === 'grant' ? 2 : r.kind === 'request' ? 3 : 4;
function sync(runtime, peer) {
  if (!runtime.checkpoint || peer.workflowVersion !== 1 || !peer.policy?.ready || !peer.indexSynced) return;
  // Upgrade/cut is delivered before data even when it is not the first journal entry.
  for (const r of Object.values(runtime.storage.data.records)) if (r.kind === 'fence' && r.policy === runtime.shared.permissions.hash) peer.sendWorkflow('record', r);
  peer.sendWorkflow('record', runtime.checkpoint);
  const records = Object.values(runtime.storage.data.records).filter(r => canRead(peer, r)).sort((a, b) => priority(a) - priority(b));
  for (let n = 0; n < records.length; n += MAX_IDS) peer.sendWorkflow('digest', { ids: records.slice(n, n + MAX_IDS).map(hash) });
}
function wire(runtime) {
  runtime.on('record', record => {
    if (!runtime.checkpoint) return;
    for (const peer of runtime.shared.peers) if (peer.workflowVersion === 1 && peer.policy?.ready && canRead(peer, record)) peer.sendWorkflow('record', record);
  });
}
module.exports = { receiveWorkflow, sync, wire };
