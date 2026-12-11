import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { runWorkerJob } from '../src/fleet/worker.js';

const job = { id: 'task-123', model: 'local-model', prompt: 'Summarize this note.' };
const endpoint = 'http://localhost:1234/v1/chat/completions';

test('worker sends a chat completion request to the configured endpoint', async t => {
  let request;
  const server = createServer(async (req, res) => {
    req.setEncoding('utf8');
    let body = '';
    for await (const chunk of req) body += chunk;
    request = { method: req.method, path: req.url, contentType: req.headers['content-type'], body };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: ' The summary.\n' } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const localEndpoint = 'http://127.0.0.1:' + server.address().port + '/v1/chat/completions';
  assert.deepEqual(await runWorkerJob(job, { endpoint: localEndpoint }), { id: job.id, text: ' The summary.\n' });
  assert.equal(request.method, 'POST');
  assert.equal(request.path, '/v1/chat/completions');
  assert.equal(request.contentType, 'application/json');
  assert.deepEqual(JSON.parse(request.body), {
    model: job.model,
    messages: [{ role: 'user', content: job.prompt }],
    stream: false
  });
});

test('worker rejects invalid jobs and endpoints before making a request', async () => {
  const fetchImpl = () => assert.fail('unexpected request');
  for (const invalid of [
    { ...job, endpoint },
    { ...job, apiKey: 'unexpected' },
    { ...job, id: 'a'.repeat(129) },
    { ...job, model: ' ' },
    { ...job, prompt: 'é'.repeat(16 * 1024 + 1) }
  ]) {
    await assert.rejects(runWorkerJob(invalid, { endpoint, fetchImpl }), /Invalid worker job/);
  }
  for (const invalid of [undefined, '/relative', 'file:///tmp/socket', 'https://user:pass@host/']) {
    await assert.rejects(runWorkerJob(job, { endpoint: invalid, fetchImpl }), /Invalid worker endpoint/);
  }
});

test('worker disables redirects and forwards the caller’s cancellation signal', async () => {
  const signal = AbortSignal.abort();
  await assert.rejects(runWorkerJob(job, {
    endpoint,
    signal,
    fetchImpl: async (url, options) => {
      assert.equal(url, endpoint);
      assert.equal(options.redirect, 'error');
      assert.equal(options.signal, signal);
      options.signal.throwIfAborted();
    }
  }), { name: 'AbortError' });
});

test('worker surfaces HTTP errors and rejects malformed or oversized completions', async () => {
  const cases = [
    [new Response('provider error', { status: 503 }), /HTTP 503/],
    [new Response(null), /empty response/],
    [new Response('invalid JSON'), /invalid JSON/],
    [Response.json({ choices: [] }), /invalid completion text/],
    [Response.json({ choices: { 0: { message: { content: 'unexpected' } } } }), /invalid completion text/],
    [Response.json({ choices: [{ message: { content: 'x'.repeat(64 * 1024 + 1) } }] }),
      /invalid completion text/],
    [new Response(' '.repeat(128 * 1024 + 1)), /exceeds 128 KiB/]
  ];
  for (const [response, error] of cases) {
    await assert.rejects(runWorkerJob(job, { endpoint, fetchImpl: async () => response }), error);
  }
});
