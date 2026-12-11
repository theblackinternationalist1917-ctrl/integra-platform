'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const createTestnet = require('hyperdht/testnet');
const keys = require('../src/main/collab/keys');
const { fixture } = require('./callFixtures');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, ms = 25000) {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error('Call network did not converge'); await wait(50); }
}
test('three isolated call workers discover peers on a local DHT, exchange encrypted media, and recover after departure', { timeout: 40000 }, async t => {
  const net = await createTestnet(10, { host: '127.0.0.1' }), f = fixture(), workers = [], states = [], frames = [0, 0, 0], problems = [];
  t.after(async () => { await Promise.all(workers.map(w => w.terminate())); await net.destroy(); });
  for (let i = 0; i < 3; i++) {
    const r = f.member(i), config = { ...r.config, topic: keys.derive(f.secret, 'integra/call/discovery/v1'), network: { bootstrap: net.bootstrap, host: '127.0.0.1' } };
    r.close();
    const worker = new Worker(path.join(__dirname, '../src/main/calls/worker.js'), { workerData: config }); workers.push(worker);
    worker.on('error', error => problems.push(error.message));
    worker.on('message', message => {
      if (message.type === 'status') states[i] = message.status;
      if (['problem', 'diagnostic'].includes(message.type)) problems.push(message.message);
      if (message.type === 'media') { frames[i]++; worker.postMessage({ type: 'consumed' }); }
    });
  }
  try { await until(() => states.length === 3 && states.every(s => s?.ready && s.participants.length === 3)); }
  catch (error) { throw new Error(`${error.message}: ${JSON.stringify({ states, problems })}`); }
  for (let i = 0; i < 20; i++) { workers[0].postMessage({ type: 'publish', kind: 'audio', data: Buffer.from('synthetic encrypted audio'), request: i }); await wait(20); }
  await until(() => frames[1] === 20 && frames[2] === 20);
  assert.equal(frames[0], 0); assert.deepEqual(problems, []);
  workers[2].postMessage({ type: 'close' });
  await until(() => states.slice(0, 2).every(s => s?.ready && s.participants.length === 2));
  workers[0].postMessage({ type: 'publish', kind: 'audio', data: Buffer.from('after departure'), request: 30 });
  await until(() => frames[1] === 21); assert.deepEqual(problems, []);
});
