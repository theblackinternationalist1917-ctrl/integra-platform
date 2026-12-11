'use strict';
const { endpointHost, DEFAULT_PROVIDER } = require('./localCredentials');

/** Only the saved, confirmed endpoint and its host-bound credential can be used here. */
async function providerModels(settings, credentialStore, request = fetch) {
  if (settings.provider === 'local') return { models: [], base_url: settings.base_url || '' };
  const base = settings.base_url || DEFAULT_PROVIDER;
  endpointHost(base);
  const url = new URL(base.replace(/\/+$/, '') + '/models');
  url.search = ''; url.hash = '';
  if (url.hostname === 'api.venice.ai') url.searchParams.set('type', 'text');
  const name = settings.key_env || 'OPENCODE_GO_API_KEY';
  const env = await credentialStore.environment(settings);
  if (!env[name]) throw new Error('Save an API key for this connection first.');
  let response;
  try {
    response = await request(url.href, { headers: { Authorization: `Bearer ${env[name]}`, Accept: 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(15000) });
  } catch { throw new Error('Could not reach the model list. Check the API address and try again.'); }
  // Provider error bodies can contain request details; do not forward them to the page.
  if (!response.ok) { await response.body?.cancel(); throw new Error(`Could not load models (HTTP ${response.status}). Check your API key and address.`); }
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error('The model list is too large. Enter a model ID instead.');
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('The service returned an invalid model list. Enter a model ID instead.'); }
  if (!Array.isArray(data.data)) throw new Error('The service did not return a model list. Enter a model ID instead.');
  const models = new Map();
  for (const item of data.data.slice(0, 2000)) {
    if (!item || typeof item.id !== 'string' || !item.id || item.id.length > 256 || /[\x00-\x1f\x7f]/.test(item.id)) continue;
    const spec = item.model_spec || {};
    if ((item.type && item.type !== 'text') || spec.offline || spec.capabilities?.supportsE2EE || item.id.startsWith('e2ee-')) continue;
    const tools = spec.capabilities?.supportsFunctionCalling;
    models.set(item.id, { id: item.id, name: typeof spec.name === 'string' ? spec.name.slice(0, 256) : item.id,
      ...(typeof tools === 'boolean' ? { tools } : {}),
      ...(typeof spec.privacy === 'string' ? { privacy: spec.privacy.slice(0, 64) } : {}) });
  }
  return { base_url: base, models: [...models.values()] };
}

module.exports = { providerModels };
