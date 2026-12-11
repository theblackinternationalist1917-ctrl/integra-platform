'use strict';
/* GUI credentials live in a private file, separate from preferences and vault contents. */
const fs = require('node:fs/promises');
const path = require('node:path');
const { constants } = require('node:fs');
const crypto = require('node:crypto');
const { openNoFollow } = require('./noFollow');
const { isPrivate, makePrivate, placePrivate } = require('./privateAcl');

const NAME = /^[A-Z][A-Z0-9_]{0,62}(?:_API_KEY|_KEY|_TOKEN)$/;
const VALUE = /^[\x21\x23-\x26\x28-\x5b\x5d-\x7e]{8,4096}$/;
const DEFAULT_PROVIDER = 'https://opencode.ai/zen/go/v1';
const DEFAULT_JEV = 'https://api.typesafe.ai';
/** Expand (expand.ai): reads web pages with its Iris and X-Ray models when its key is saved. */
const EXPAND = { name: 'EXPAND_API_KEY', url: 'https://api.expand.ai' };

function checkName(name) {
  if (typeof name !== 'string' || !NAME.test(name) || /[\r\n]/.test(name) || /^(?:DYLD_|LD_|PYTHON)/.test(name)) {
    throw new Error('Credential names must look like NAME_API_KEY, NAME_KEY or NAME_TOKEN');
  }
  return name;
}

function endpointHost(url) {
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('Enter a valid HTTPS endpoint'); }
  const host = parsed.hostname.toLowerCase();
  if (!host || parsed.username || parsed.password ||
      (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(host)))) {
    throw new Error('API keys require an HTTPS endpoint (or HTTP on this computer)');
  }
  return parsed.host.toLowerCase();
}

function createCredentialStore(file, protection = null) {
  let queue = Promise.resolve();
  const serial = fn => { const result = queue.catch(() => {}).then(fn); queue = result; return result; };
  async function read() {
    let handle;
    try {
      handle = await openNoFollow(file, constants.O_RDONLY | constants.O_NONBLOCK);
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || !await isPrivate(file, stat) || stat.size > 1024 * 1024) throw new Error('The credential file must be private (mode 0600)');
      let data;
      try { data = JSON.parse(await handle.readFile('utf8')); } catch { throw new Error('Invalid credential store'); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid credential store');
      for (const [name, item] of Object.entries(data)) {
        checkName(name);
        if (!item || typeof item.host !== 'string' || item.host.length > 2048 ||
            (typeof item.value === 'string' ? !VALUE.test(item.value) || /[\r\n]/.test(item.value)
              : typeof item.encrypted !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(item.encrypted) || item.encrypted.length > 16384))
          throw new Error('Invalid credential store');
      }
      return data;
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    } finally { await handle?.close(); }
  }
  async function write(data) {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
      await makePrivate(temp);
      await placePrivate(temp, file);
    } finally { await fs.rm(temp, { force: true }); }
  }
  async function migrate(data, persist = true) {
    if (!protection) return;
    let changed = false;
    for (const item of Object.values(data)) {
      if (!Object.hasOwn(item, 'value')) continue;
      item.encrypted = await protection.encrypt(item.value); delete item.value; changed = true;
    }
    if (changed && persist) await write(data);
  }
  return {
    status(names) { return serial(async () => {
      const data = await read();
      return Object.fromEntries(names.map(name => [checkName(name), Boolean(data[name]) || Boolean(process.env[name])]));
    }); },
    /**
     * One saved value, for a caller that has to send it itself rather than hand it to an engine —
     * the release token (releaseApi.js). Null when nothing is saved; the page never receives it.
     */
    value(name) { return serial(async () => {
      checkName(name);
      const data = await read();
      const item = data[name];
      if (!item) return null;
      if (item.encrypted) return (await protection?.decrypt(item.encrypted)) ?? null;
      return typeof item.value === 'string' ? item.value : null;
    }); },
    set(name, value, url) { return serial(async () => {
      checkName(name);
      if (typeof value !== 'string' || !VALUE.test(value) || /[\r\n]/.test(value)) throw new Error('That does not look like an API key');
      const data = await read();
      data[name] = protection ? { encrypted: await protection.encrypt(value), host: endpointHost(url) } : { value, host: endpointHost(url) };
      await migrate(data, false);
      await write(data);
    }); },
    delete(name) { return serial(async () => {
      checkName(name);
      const data = await read();
      delete data[name];
      await migrate(data, false);
      await write(data);
    }); },
    environment(settings = {}) { return serial(async () => {
      const data = await read();
      await migrate(data);
      const requested = [
        ['TYPESAFE_API_KEY', process.env.TYPESAFE_BASE_URL || DEFAULT_JEV],
        [EXPAND.name, EXPAND.url],
      ];
      requested.unshift([settings.key_env || 'OPENCODE_GO_API_KEY', settings.base_url || DEFAULT_PROVIDER]);
      // A private Chutes deployment is switched on and off with the account key (chutes_power.py).
      if (settings.chutes_id) requested.push(['CHUTES_MANAGEMENT_KEY', 'https://api.chutes.ai']);
      if (settings.verifier === 'model' && settings.verifier_key_env) {
        requested.push([settings.verifier_key_env, settings.verifier_base_url]);
      }
      const env = {}, bindings = {}, hosts = new Map();
      for (const [name, url] of requested) {
        checkName(name);
        const host = endpointHost(url);
        if (hosts.has(name) && hosts.get(name) !== host)
          throw new Error('Use separate credential names for different endpoint hosts');
        hosts.set(name, host);
        const item = data[name];
        const value = item ? (item.host !== host ? null : item.encrypted
          ? await protection?.decrypt(item.encrypted) : item.value) : process.env[name];
        if (item?.encrypted && item.host === host && !value) throw new Error('Secure credential storage could not decrypt the key');
        if (value && (typeof value !== 'string' || !VALUE.test(value) || /[\r\n]/.test(value))) throw new Error('Invalid saved credential');
        if (value) { env[name] = value; bindings[name] = host; }
      }
      env.INTEGRA_CREDENTIAL_BINDINGS = JSON.stringify(bindings);
      return env;
    }); },
  };
}

module.exports = { createCredentialStore, endpointHost, DEFAULT_PROVIDER, DEFAULT_JEV, EXPAND, checkName };
