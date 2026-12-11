'use strict';
/*
 * The secrets of shared vaults: this device's key, and each vault's key (plus the admin key
 * on the device that created it).
 *
 * Every value is encrypted by the OS key store before it touches disk (credentialProtection.js,
 * the same as saved API keys), inside a private file (privateFile.js). There is no fallback:
 * with secure storage unavailable, shared vaults stop rather than keep keys in plain text.
 * Decrypted secrets stay in memory for the session so the OS is asked once, not per call.
 */
const { readPrivateJson, writePrivateJson, serialQueue } = require('./privateFile');
const { newSigningPair } = require('./keys');
const { plainCredential } = require('./admission');

const VAULT_ID = /^[0-9a-f]{32}$/;
const ENCRYPTED = /^[A-Za-z0-9+/]+={0,2}$/;

function validate(data) {
  for (const key of Object.keys(data)) if (key !== 'device' && key !== 'vaults') throw new Error('Invalid shared-vault key store');
  const item = (value) => {
    if (!value || typeof value.encrypted !== 'string' || !ENCRYPTED.test(value.encrypted) || value.encrypted.length > 16384) {
      throw new Error('Invalid shared-vault key store');
    }
  };
  if (data.device !== undefined) item(data.device);
  if (data.vaults !== undefined) {
    if (!data.vaults || typeof data.vaults !== 'object' || Array.isArray(data.vaults)) throw new Error('Invalid shared-vault key store');
    for (const [id, value] of Object.entries(data.vaults)) {
      if (!VAULT_ID.test(id)) throw new Error('Invalid shared-vault key store');
      item(value);
    }
  }
  return data;
}

const b64 = (buffer) => Buffer.from(buffer).toString('base64');
const buf = (value, size) => {
  const out = Buffer.from(String(value || ''), 'base64');
  if (out.length !== size) throw new Error('Invalid shared-vault key');
  return out;
};

function createSecretStore(file, protection) {
  if (!protection) throw new Error('Secure storage is required for shared vaults');
  const serial = serialQueue();
  const cache = new Map();
  const read = async () => validate(await readPrivateJson(file, 'shared-vault key store'));
  const seal = async (value) => ({ encrypted: await protection.encrypt(JSON.stringify(value)) });
  const unseal = async (item) => {
    const textValue = await protection.decrypt(item.encrypted);
    if (!textValue) throw new Error('Secure storage could not decrypt a shared-vault key');
    try { return JSON.parse(textValue); } catch { throw new Error('Invalid shared-vault key'); }
  };

  return {
    /** This install's signing pair, made on first use. */
    device() {
      return serial(async () => {
        if (cache.has('device')) return cache.get('device');
        const data = await read();
        let pair;
        if (data.device) {
          const raw = await unseal(data.device);
          pair = { publicKey: buf(raw.publicKey, 32), secretKey: buf(raw.secretKey, 64) };
        } else {
          pair = newSigningPair();
          data.device = await seal({ publicKey: b64(pair.publicKey), secretKey: b64(pair.secretKey) });
          await writePrivateJson(file, data);
        }
        cache.set('device', pair);
        return pair;
      });
    },

    /**
     * `{ key, epoch, previous, cred?, adminSecretKey? }`, or null for a vault this device holds
     * no key for. `cred` is this device's admission (admission.js); a vault joined before
     * admission existed has none.
     */
    vault(vaultId) {
      return serial(async () => {
        if (!VAULT_ID.test(vaultId)) throw new Error('Invalid vault id');
        if (cache.has(vaultId)) return cache.get(vaultId);
        const item = (await read()).vaults?.[vaultId];
        if (!item) return null;
        const raw = await unseal(item);
        const epoch = Number(raw.epoch);
        if (!Number.isInteger(epoch) || epoch < 0 || epoch > 0xffffffff) throw new Error('Invalid shared-vault key');
        const previous = Array.isArray(raw.previous) ? raw.previous.slice(-64).map((p) => ({ epoch: Number(p.epoch), key: buf(p.key, 32) })) : [];
        const cred = raw.cred && typeof raw.cred === 'object' ? plainCredential(raw.cred) : null;
        const value = { key: buf(raw.key, 32), epoch, previous, ...(cred ? { cred } : {}), ...(raw.adminSecretKey ? { adminSecretKey: buf(raw.adminSecretKey, 64) } : {}), ...(raw.pendingAuthority ? { pendingAuthority: buf(raw.pendingAuthority, 64) } : {}) };
        cache.set(vaultId, value);
        return value;
      });
    },

    /** `previous`: earlier epochs' keys, kept to recognise (and move on) members still on one. */
    setVault(vaultId, { key, epoch, adminSecretKey, pendingAuthority, previous = [], cred = null }) {
      return serial(async () => {
        if (!VAULT_ID.test(vaultId)) throw new Error('Invalid vault id');
        const data = await read();
        data.vaults = data.vaults || {};
        const old = previous.slice(-64).map((p) => ({ epoch: p.epoch, key: b64(p.key) }));
        const extra = { ...(cred ? { cred: plainCredential(cred) } : {}) };
        data.vaults[vaultId] = await seal({ key: b64(key), epoch, previous: old, ...extra, ...(adminSecretKey ? { adminSecretKey: b64(adminSecretKey) } : {}), ...(pendingAuthority ? { pendingAuthority: b64(pendingAuthority) } : {}) });
        await writePrivateJson(file, data);
        cache.set(vaultId, { key: Buffer.from(key), epoch, previous: previous.map((p) => ({ epoch: p.epoch, key: Buffer.from(p.key) })), ...extra, ...(adminSecretKey ? { adminSecretKey: Buffer.from(adminSecretKey) } : {}), ...(pendingAuthority ? { pendingAuthority: Buffer.from(pendingAuthority) } : {}) });
      });
    },

    deleteVault(vaultId) {
      return serial(async () => {
        const data = await read();
        if (data.vaults) delete data.vaults[vaultId];
        await writePrivateJson(file, data);
        cache.delete(vaultId);
      });
    },
  };
}

module.exports = { createSecretStore };
