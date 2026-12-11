'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { providerModels } = require('../src/main/providerModels');
const { createCredentialStore } = require('../src/main/localCredentials');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const settings = { provider: 'openai-compatible', base_url: 'https://api.venice.ai/api/v1', key_env: 'VENICE_API_KEY' };
const credentials = { environment: async () => ({ VENICE_API_KEY: 'fixture-secret' }) };
const reply = data => new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });

test('discovery uses the saved endpoint, scopes text models and exposes model capabilities without keys', async () => {
  let called;
  const result = await providerModels(settings, credentials, async (url, options) => {
    called = { url, options };
    return reply([
      { id: 'private-model', type: 'text', model_spec: { name: 'Private model', privacy: 'private', capabilities: { supportsFunctionCalling: true } } },
      { id: 'chat-only', model_spec: { capabilities: { supportsFunctionCalling: false } } },
      { id: 'image-only', type: 'image' }, { id: 'offline', model_spec: { offline: true } },
      { id: 'e2ee-only', model_spec: { capabilities: { supportsE2EE: true } } },
      null, { id: 'bad\nmodel' },
    ]);
  });
  assert.equal(called.url, 'https://api.venice.ai/api/v1/models?type=text');
  assert.equal(called.options.headers.Authorization, 'Bearer fixture-secret');
  assert.equal(called.options.redirect, 'error', 'a model-list redirect cannot forward a key');
  assert.deepEqual(result.models, [
    { id: 'private-model', name: 'Private model', tools: true, privacy: 'private' },
    { id: 'chat-only', name: 'chat-only', tools: false },
  ]);
  assert.equal(JSON.stringify(result).includes('fixture-secret'), false);
});

test('a key bound to another host cannot be used for model discovery', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-model-keys-'));
  try {
    const store = createCredentialStore(path.join(dir, 'keys.json'));
    await store.set('VENICE_API_KEY', 'fixture-secret', settings.base_url);
    let reached = false;
    await assert.rejects(providerModels({ ...settings, base_url: 'https://other.example/v1' }, store,
      async () => { reached = true; return reply([]); }), /Save an API key/);
    assert.equal(reached, false);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('HTTP errors never expose the service response body or credentials', async () => {
  await assert.rejects(providerModels(settings, credentials, async () => new Response('fixture-secret', { status: 401 })),
    error => /HTTP 401/.test(error.message) && !error.message.includes('fixture-secret'));
  await assert.rejects(providerModels(settings, credentials, async () => { throw new Error('fixture-secret'); }),
    error => !error.message.includes('fixture-secret'));
});

test('custom model lists may omit capabilities; malformed or oversized responses are rejected', async () => {
  const custom = { ...settings, base_url: 'https://custom.example/v1/' };
  assert.deepEqual((await providerModels(custom, credentials, async url => {
    assert.equal(url, 'https://custom.example/v1/models'); return reply([{ id: 'custom-model' }]);
  })).models, [{ id: 'custom-model', name: 'custom-model' }]);
  await assert.rejects(providerModels(settings, credentials, async () => new Response('{}')), /did not return a model list/);
  await assert.rejects(providerModels(settings, credentials, async () => new Response('invalid')), /invalid model list/);
  await assert.rejects(providerModels(settings, credentials, async () => new Response('x'.repeat(2 * 1024 * 1024 + 1))), /too large/);
});
