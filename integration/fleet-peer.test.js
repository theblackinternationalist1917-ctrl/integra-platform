import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { openQueue } from '../src/fleet/queue.js';
import { runWorkerJob } from '../src/fleet/worker.js';

// Explicit operator-run smoke with temporary replicas and a synthetic, public prompt.
test('a requester reconnects to collect a real inference result over Integra peers', async t => {
  assert.ok(process.env.INTEGRA_CHECKOUT, 'Set INTEGRA_CHECKOUT to the original source checkout');
  assert.ok(process.env.FLEET_MODEL, 'Set FLEET_MODEL to an installed model');
  const require = createRequire(join(resolve(process.env.INTEGRA_CHECKOUT), 'package.json'));
  const { room, connect, until } = require('./test/collabRoom.js');
  const keys = require('./src/main/collab/keys.js');
  const group = await room(t);
  const requester = await group.member('requester');
  const worker = await group.member('worker');
  const workerId = worker.device.publicKey.toString('hex');
  const packet = { id: randomUUID(), model: process.env.FLEET_MODEL, prompt: 'What is two plus two? Answer with one digit.' };
  const requestFile = packet.id + '-request.md';
  const resultFile = packet.id + '-result.md';
  const db = join(group.base, 'requester.sqlite');
  const queue = openQueue(db);
  try {
    queue.submit({ ...packet, worker: workerId });
  } finally { queue.close(); }
  const link = connect(requester, worker);
  await requester.vault.create(requestFile, JSON.stringify(packet));
  await until(() => worker.read(requestFile));
  link.close();
  await until(() => requester.online().length === 0);
  const result = await runWorkerJob(JSON.parse(await worker.read(requestFile)), {
    endpoint: process.env.FLEET_ENDPOINT || 'http://127.0.0.1:11434/v1/chat/completions',
    signal: AbortSignal.timeout(120000)
  });
  const resultBytes = Buffer.from(JSON.stringify(['integra.fleet.result.preview/1', result.id, result.text]));
  const signature = keys.sign(resultBytes, worker.device.secretKey);
  await worker.vault.create(resultFile, JSON.stringify({ ...result, signature: signature.toString('hex') }));
  connect(requester, worker);
  await until(() => requester.read(resultFile));
  const delivered = JSON.parse(await requester.read(resultFile));
  const resumed = openQueue(db);
  try {
    assert.equal(delivered.id, packet.id);
    const bytes = Buffer.from(JSON.stringify(['integra.fleet.result.preview/1', delivered.id, delivered.text]));
    const assigned = Buffer.from(resumed.get(delivered.id).worker, 'hex');
    assert.ok(keys.verify(Buffer.from(delivered.signature, 'hex'), bytes, assigned));
    resumed.complete(delivered.id, workerId, delivered.text);
    assert.equal(resumed.get(packet.id).text, result.text);
    assert.match(resumed.get(packet.id).text, /\b(4|four)\b/i);
  } finally { resumed.close(); }
});
