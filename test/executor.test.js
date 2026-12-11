import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openQueue } from '../src/fleet/queue.js';
import { createExecutor } from '../src/fleet/executor.js';

test('features share a durable provider path with explicit disclosure authorization', async t => {
  const queue = openQueue(':memory:');
  t.after(() => queue.close());
  const calls = [];
  const executor = createExecutor({
    queue,
    providers: new Map([['home', { model: 'example', endpoint: 'http://127.0.0.1:11434/v1/chat/completions' }]]),
    authorize: ({ feature }) => feature !== 'private',
    fetchImpl: async (_url, options) => {
      calls.push(JSON.parse(options.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: 'A title' } }] }));
    }
  });
  await assert.rejects(executor.submit({ providerId: 'home', feature: 'private', prompt: 'secret' }), /denied/);
  const task = await executor.submit({ providerId: 'home', feature: 'quick-notes', prompt: 'Suggest a title' });
  assert.equal(task.status, 'queued');
  assert.equal((await executor.run(task.id)).text, 'A title');
  assert.equal((await executor.run(task.id)).text, 'A title');
  assert.equal(calls.length, 1);
});

test('queued disclosure is checked again and bound to the original endpoint', async t => {
  const queue = openQueue(':memory:');
  t.after(() => queue.close());
  let allowed = true;
  const provider = { model: 'example', endpoint: 'http://127.0.0.1:11434/v1/chat/completions' };
  const executor = createExecutor({
    queue,
    providers: new Map([['home', provider]]),
    authorize: async () => allowed,
    fetchImpl: async () => { throw new Error('must not send'); }
  });
  const task = await executor.submit({ providerId: 'home', feature: 'builder', prompt: 'private' });
  allowed = false;
  await assert.rejects(executor.run(task.id), /denied/);
  allowed = true;
  provider.endpoint = 'http://127.0.0.1:9999/v1/chat/completions';
  await assert.rejects(executor.run(task.id), /unavailable/);
});
