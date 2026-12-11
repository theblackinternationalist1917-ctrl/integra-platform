'use strict';
const { serialQueue } = require('./privateFile');
const states = new WeakMap();
function state(service) {
  if (!states.has(service)) states.set(service, { queues: new Map(), pending: new Set(), coalesced: new Map() });
  return states.get(service);
}
/** One owner of each vault's network, secrets and registration at a time. */
function runVault(service, id, work, coalesce = '') {
  if (service.closing) return Promise.reject(new Error('Integra is quitting'));
  const s = state(service), key = `${id}:${coalesce}`;
  if (coalesce && s.coalesced.has(key)) return s.coalesced.get(key);
  if (!s.queues.has(id)) s.queues.set(id, serialQueue());
  const pending = s.queues.get(id)(() => {
    if (service.closing) throw new Error('Integra is quitting');
    return work();
  });
  s.pending.add(pending);
  if (coalesce) s.coalesced.set(key, pending);
  const clean = () => { s.pending.delete(pending); if (s.coalesced.get(key) === pending) s.coalesced.delete(key); };
  pending.then(clean, clean);
  return pending;
}
async function drain(service) { await Promise.allSettled([...state(service).pending]); }
async function dispose(live) {
  live.shared.stopping = true;
  const failures = [];
  try { await live.swarm.destroy(); } catch (error) { failures.push(error); }
  try { await live.shared.close(); } catch (error) { failures.push(error); }
  if (failures.length) throw new AggregateError(failures, 'Shared-vault cleanup failed');
}
/** A folder to share or join into: absolute, made if needed, and really a folder. */
async function realFolder(root) {
  if (typeof root !== 'string' || !require('node:path').isAbsolute(root)) throw new Error('Choose a folder');
  const fs = require('node:fs/promises');
  await fs.mkdir(root, { recursive: true });
  const real = await fs.realpath(root);
  if (!(await fs.stat(real)).isDirectory()) throw new Error('Choose a folder');
  return real;
}

module.exports = { runVault, drain, dispose, realFolder };
