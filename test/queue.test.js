import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openQueue } from '../src/fleet/queue.js';

const job = { id: 'job-1', worker: '1', model: 'example-model', prompt: 'Summarize the guide' };

test('a queued job and its first accepted result survive requester restarts', t => {
  const root = mkdtempSync(join(tmpdir(), 'integra-queue-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const filename = join(root, 'queue.sqlite');
  const queued = { ...job, status: 'queued', text: null };
  const completed = { ...job, status: 'completed', text: 'First result' };

  let queue = openQueue(filename);
  try {
    assert.equal(queue.get(job.id), null);
    assert.deepEqual(queue.submit(job), queued);
  } finally { queue.close(); }

  queue = openQueue(filename);
  try {
    assert.deepEqual(queue.get(job.id), queued);
    assert.throws(() => queue.complete(job.id, 'another-worker', 'Wrong result'), /different worker/);
    assert.throws(() => queue.complete(job.id, 1, 'Wrong result'), /must be strings/);
    assert.deepEqual(queue.get(job.id), queued);
    assert.deepEqual(queue.complete(job.id, job.worker, completed.text), completed);
  } finally { queue.close(); }

  queue = openQueue(filename);
  try {
    assert.deepEqual(queue.get(job.id), completed);
    assert.deepEqual(queue.complete(job.id, job.worker, 'Late result'), completed);
    assert.deepEqual(queue.submit(job), completed);
    assert.throws(() => queue.submit({ ...job, prompt: 'Different task' }), /Job ID already used/);
    assert.throws(() => queue.complete(job.id, 'another-worker', 'Wrong result'), /different worker/);
    assert.deepEqual(queue.get(job.id), completed);
  } finally { queue.close(); }
});
