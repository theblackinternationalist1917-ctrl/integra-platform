import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openQueue } from '../src/fleet/queue.js';
import { runWorkerJob } from '../src/fleet/worker.js';

test('a requester reopens its queue and reads the assigned worker’s result', { timeout: 10_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'integra-fleet-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const filename = join(root, 'queue.sqlite');
  const job = { id: 'bulletin-summary', worker: 'worker-a', model: 'local-test', prompt: 'Summarize the bulletin' };
  const expected = 'The bulletin asks for a guide review.';
  const requests = [];
  const server = createServer(async (request, response) => {
    try {
      let body = '';
      request.setEncoding('utf8');
      for await (const chunk of request) body += chunk;
      requests.push({ method: request.method, url: request.url, body: JSON.parse(body) });
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: expected } }] }));
    } catch {
      response.writeHead(400).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  const endpoint = `http://127.0.0.1:${server.address().port}/v1/chat/completions`;

  const requester = openQueue(filename);
  try {
    requester.submit(job);
  } finally {
    requester.close();
  }

  const worker = openQueue(filename);
  try {
    assert.throws(() => worker.complete(job.id, 'other-worker', 'Incorrect result'), /worker/i);
    const queued = worker.get(job.id);
    assert.equal(queued.status, 'queued');
    assert.equal(queued.worker, job.worker);
    const { id, model, prompt } = queued;
    const result = await runWorkerJob({ id, model, prompt }, { endpoint, signal: t.signal });
    assert.deepEqual(result, { id: job.id, text: expected });
    worker.complete(result.id, job.worker, result.text);
  } finally {
    worker.close();
  }

  const reopened = openQueue(filename);
  try {
    const recovered = reopened.get(job.id);
    assert.equal(recovered.status, 'completed');
    assert.equal(recovered.text, expected);
  } finally {
    reopened.close();
  }
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].url, '/v1/chat/completions');
  assert.equal(requests[0].body.model, job.model);
  assert.deepEqual(requests[0].body.messages, [{ role: 'user', content: job.prompt }]);
  assert.equal(requests[0].body.stream, false);
});
