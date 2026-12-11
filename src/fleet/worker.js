const maxResponseBytes = 128 * 1024;

function boundedString(value, maxBytes) {
  return typeof value === 'string' && Buffer.byteLength(value) <= maxBytes && value.trim() !== '';
}

async function readCompletion(response) {
  if (!response.body) throw new Error('Worker endpoint returned an empty response');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let body = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxResponseBytes) throw new Error('Worker response exceeds 128 KiB');
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }

  let completion;
  try {
    completion = JSON.parse(body);
  } catch {
    throw new Error('Worker endpoint returned invalid JSON');
  }
  const choices = completion?.choices;
  const content = Array.isArray(choices) ? choices[0]?.message?.content : undefined;
  if (!boundedString(content, 64 * 1024)) throw new Error('Worker endpoint returned invalid completion text');
  return content;
}

export async function runWorkerJob(job, { endpoint, fetchImpl = fetch, signal } = {}) {
  if (!job || typeof job !== 'object' || Object.keys(job).length !== 3
      || !['id', 'model', 'prompt'].every(key => Object.hasOwn(job, key))) {
    throw new Error('Invalid worker job');
  }
  const { id, model, prompt } = job;
  if (!boundedString(id, 128) || !boundedString(model, 256) || !boundedString(prompt, 32 * 1024)) {
    throw new Error('Invalid worker job');
  }

  const url = URL.parse(endpoint);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error('Invalid worker endpoint URL');
  }
  const response = await fetchImpl(url.href, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], stream: false }),
    redirect: 'error',
    signal
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Worker endpoint returned HTTP ' + response.status);
  }
  return { id, text: await readCompletion(response) };
}
