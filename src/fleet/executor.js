import { randomUUID } from 'node:crypto';
import { runWorkerJob } from './worker.js';

/**
 * Shared inference entry point. The host owns providers and authorization;
 * callers supply only their task and an approved provider identifier.
 */
export function createExecutor({ queue, providers, authorize, fetchImpl = fetch }) {
  const running = new Map();
  return {
    async submit({ id = randomUUID(), providerId, feature, prompt }) {
      const provider = providers.get(providerId);
      if (!provider) throw new Error('Inference provider unavailable');
      if (!await authorize({ feature, providerId, prompt, endpoint: provider.endpoint })) throw new Error('Inference disclosure denied');
      return queue.submit({ id, worker: providerId, model: provider.model, prompt, feature, endpoint: provider.endpoint });
    },
    async run(id, { signal } = {}) {
      const job = queue.get(id);
      if (!job) throw new Error('Unknown inference task');
      if (job.status === 'completed') return job;
      const provider = providers.get(job.worker);
      if (!provider || provider.model !== job.model || !job.feature || provider.endpoint !== job.endpoint)
        throw new Error('Inference provider unavailable');
      if (!await authorize({ feature: job.feature, providerId: job.worker, prompt: job.prompt, endpoint: job.endpoint }))
        throw new Error('Inference disclosure denied');
      if (running.has(id)) return running.get(id);
      const operation = (async () => {
        const result = await runWorkerJob(
          { id: job.id, model: job.model, prompt: job.prompt },
          { endpoint: job.endpoint, fetchImpl, signal }
        );
        return queue.complete(result.id, job.worker, result.text);
      })();
      running.set(id, operation);
      try { return await operation; } finally { running.delete(id); }
    },
    get(id) { return queue.get(id); }
  };
}
