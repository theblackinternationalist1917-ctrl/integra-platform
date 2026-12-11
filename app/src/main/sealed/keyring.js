'use strict';
/*
 * The app's key hierarchy (plan 06 §5.1), held in main and never sent to a window.
 *
 *   DK  device key        32 random bytes, kept by the OS keychain (`protection`), never written plain
 *   PK  passcode key      Argon2id of the passcode and this install's salt; derived at unlock only
 *   UK  unlock key        BLAKE2b keyed by DK over PK (or over a fixed label with no passcode)
 *   RK  recovery key      32 random bytes, shown once as 13 groups of 4 letters
 *   AK  app key           wraps app-wide stores (`sealedStore({ scope: 'app' })`)
 *   DMK device vault key  what every vault header's device wrap is sealed under
 *
 * `keys.json` holds AK and DMK twice, sealed under UK and under RK. A passcode never wraps anything
 * on its own: it is always mixed with DK, so a copied folder cannot be attacked by guessing it.
 * Because vault headers are sealed under DMK and not under UK, changing the passcode re-wraps one
 * small entry here instead of every vault's header.
 *
 * Wrong passcodes are slowed (0, 0, 0, 1 s, 5 s, 30 s, then 60 s each). The count is kept in
 * `keys.json` so a restart does not reset it, and nothing is ever wiped.
 *
 * Without a working keychain (Linux with no keyring) there is nothing to bind the passcode to, so a
 * passcode is required and UK comes from the passcode alone.
 */
const sodium = require('sodium-native');
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeDurable } = require('../jsonFile');
const { random, seal, open, hash, zero, sealError } = require('./crypto');
const recoveryText = require('./recoveryKey');

const FORMAT = 'integra-keys';
const FILE = 'keys.json';
const DELAYS_MS = [0, 0, 0, 1000, 5000, 30000, 60000];
const KDF = { opslimit: 3, memlimit: 64 * 1024 * 1024 };
const secretsAd = (deviceId) => Buffer.from(`integra/keys/${deviceId}`);

/** Locked memory where the runtime allows it. Electron's memory cage makes `sodium_malloc` fail, so there it is an ordinary buffer (zeroed after use like the rest). */
function secureBytes(size) {
  try { return sodium.sodium_malloc(size); } catch { return Buffer.alloc(size); }
}

function stretch(passcode, salt, kdf) {
  const out = secureBytes(32);
  const word = Buffer.from(String(passcode).normalize('NFKC'));
  try { sodium.crypto_pwhash(out, word, salt, kdf.opslimit, kdf.memlimit, sodium.crypto_pwhash_ALG_ARGON2ID13); } finally { zero(word); }
  return out;
}

const unlockKeyFrom = (dk, pk) => hash(pk ? ['integra/unlock/v1', pk] : ['integra/unlock/v1/none'], dk);

class Keyring {
  /** `dir` is the app data folder; `protection` is `{ encrypt, decrypt }` over strings (credentialProtection). */
  constructor({ dir, protection, now = Date.now, kdf = KDF }) {
    this.file = path.join(dir, FILE);
    this.protection = protection; this.now = now; this.kdf = kdf;
    this.record = null; this.keys = null;
  }

  static async load(options) {
    const ring = new Keyring(options);
    let text;
    try { text = await fs.readFile(ring.file, 'utf8'); } catch (error) {
      if (error.code === 'ENOENT') return ring;
      throw error;
    }
    try {
      const record = JSON.parse(text);
      if (record.format !== FORMAT || !record.deviceId || !record.secrets || !record.recovery) throw new Error('shape');
      if ((record.minReader || 1) > 1) throw sealError('newer', 'Made by a newer Integra — update to open it');
      ring.record = record;
    } catch (error) {
      if (error.code === 'newer') throw error;
      // Never read as "no keys yet": a new set would strand every vault except through the recovery key.
      await fs.rename(ring.file, `${ring.file}.unreadable-${new Date(ring.now()).toISOString().replace(/[:.]/g, '-')}`).catch(() => {});
      throw sealError('unreadable', 'The key file could not be read and was set aside');
    }
    return ring;
  }

  get initialised() { return !!this.record; }
  get hasPasscode() { return !!this.record?.passcode; }
  get locked() { return !this.keys; }
  get deviceId() { return this.record?.deviceId || null; }
  /** Milliseconds until another passcode attempt is allowed. */
  get waitMs() {
    const a = this.record?.attempts;
    if (!a?.failures) return 0;
    const delay = DELAYS_MS[Math.min(a.failures, DELAYS_MS.length - 1)];
    return Math.max(0, delay - (this.now() - a.at));
  }
  status() { return { initialised: this.initialised, hasPasscode: this.hasPasscode, locked: this.locked, waitMs: this.waitMs }; }

  get appKey() { return this.#need().ak; }
  /** The key a vault's device wrap is sealed under (what `SealedBackend` calls `unlockKey`). */
  get vaultKey() { return this.#need().dmk; }
  /** The key a new vault's recovery wrap is sealed under: held only while unlocked, so every vault opens with the one recovery key. */
  get recoveryKey() { return this.#need().rk; }
  #need() { if (!this.keys) throw sealError('locked', 'Integra is locked'); return this.keys; }

  async #save() { await writeDurable(this.file, `${JSON.stringify(this.record, null, 2)}\n`); }

  /** This install's device key, from the keychain (all zeros on a passcode-only install). */
  async #loadDk() {
    if (!this.record.dk) return Buffer.alloc(32);
    try { return Buffer.from(await this.protection.decrypt(this.record.dk), 'base64'); } catch {
      throw sealError('keychain', 'The saved key for this computer is gone — use the recovery key');
    }
  }

  /** A new device key and its keychain form; `wrapped` is null when there is no protected key store. */
  async #newDk() {
    const dk = random(32);
    try { return { dk, wrapped: await this.protection.encrypt(dk.toString('base64')) }; } catch { return { dk: Buffer.alloc(32), wrapped: null }; }
  }

  #wrapSecrets(unlock, recovery, secrets, deviceId) {
    const body = Buffer.concat([secrets.ak, secrets.dmk, secrets.rk]);
    const ad = secretsAd(deviceId);
    return { secrets: seal(unlock, body, ad).toString('base64'), recovery: seal(recovery, body, ad).toString('base64') };
  }

  #unpack(body) { return { ak: Buffer.from(body.subarray(0, 32)), dmk: Buffer.from(body.subarray(32, 64)), rk: Buffer.from(body.subarray(64, 96)) }; }

  /**
   * First run: makes every key and writes `keys.json`. Returns the recovery key as text, to show once.
   * Leaves the ring unlocked.
   */
  async setup({ passcode = '' } = {}) {
    if (this.record) throw sealError('exists', 'Keys are already set up');
    const made = await this.#newDk();
    if (!made.wrapped && !passcode) throw sealError('passcode-required', 'This computer has no protected key store, so a passcode is required');
    const deviceId = random(8).toString('hex');
    const salt = random(sodium.crypto_pwhash_SALTBYTES);
    const pk = passcode ? stretch(passcode, salt, this.kdf) : null;
    const uk = unlockKeyFrom(made.dk, pk);
    const rk = random(32);
    const secrets = { ak: random(32), dmk: random(32), rk: Buffer.from(rk) };
    this.record = { format: FORMAT, version: 1, minReader: 1, deviceId, created: new Date(this.now()).toISOString(),
      dk: made.wrapped, passcode: !!passcode, salt: salt.toString('base64'), kdf: this.kdf, attempts: { failures: 0, at: 0 },
      ...this.#wrapSecrets(uk, rk, secrets, deviceId) };
    await this.#save();
    this.keys = secrets;
    zero(made.dk); zero(uk); if (pk) zero(pk);
    const text = recoveryText.encode(rk); zero(rk);
    return { recoveryKey: text };
  }

  async #derive(passcode) {
    const dk = await this.#loadDk();
    const pk = this.record.passcode ? stretch(passcode, Buffer.from(this.record.salt, 'base64'), this.record.kdf) : null;
    const uk = unlockKeyFrom(dk, pk);
    zero(dk); if (pk) zero(pk);
    return uk;
  }

  /** Unlocks with the passcode (ignored when none is set). Throws `wait` while slowed, `passcode` when wrong. */
  async unlock({ passcode = '' } = {}) {
    if (!this.record) throw sealError('uninitialised', 'No keys yet');
    if (this.keys) return;
    const wait = this.waitMs;
    if (wait > 0) throw Object.assign(sealError('wait', 'Too many attempts'), { waitMs: wait });
    if (this.record.passcode && !passcode) throw Object.assign(sealError('passcode', 'Passcode needed'), { waitMs: this.waitMs });
    const uk = await this.#derive(passcode);
    let body;
    try { body = open(uk, Buffer.from(this.record.secrets, 'base64'), secretsAd(this.record.deviceId)); } catch {
      zero(uk);
      if (!this.record.passcode) throw sealError('keychain', 'The saved key for this computer does not open the vault keys — use the recovery key');
      this.record.attempts = { failures: this.record.attempts.failures + 1, at: this.now() };
      await this.#save();
      throw Object.assign(sealError('passcode', 'That passcode is not right'), { waitMs: this.waitMs });
    }
    zero(uk);
    this.keys = this.#unpack(body); zero(body);
    if (this.record.attempts.failures) { this.record.attempts = { failures: 0, at: 0 }; await this.#save(); }
  }

  /**
   * Opens with the recovery key (a new Mac, a lost keychain item, a forgotten passcode). The device gets
   * a fresh device key and the given new passcode (or none), and the ring is left unlocked.
   */
  async unlockWithRecovery(text, { passcode = '' } = {}) {
    if (!this.record) throw sealError('uninitialised', 'No keys yet');
    const rk = recoveryText.decode(text);
    let body;
    try { body = open(rk, Buffer.from(this.record.recovery, 'base64'), secretsAd(this.record.deviceId)); } catch {
      zero(rk); throw sealError('recovery', 'That recovery key does not match');
    }
    const secrets = this.#unpack(body); zero(body);
    await this.#install(secrets, rk, passcode);
    this.keys = secrets; zero(rk);
  }

  /** Writes `keys.json` anew for this device under a fresh device key and the given passcode. */
  async #install(secrets, rk, passcode) {
    const made = await this.#newDk();
    if (!made.wrapped && !passcode) throw sealError('passcode-required', 'This computer has no protected key store, so a passcode is required');
    const salt = random(sodium.crypto_pwhash_SALTBYTES);
    const pk = passcode ? stretch(passcode, salt, this.kdf) : null;
    const uk = unlockKeyFrom(made.dk, pk);
    this.record = { ...this.record, dk: made.wrapped, passcode: !!passcode, salt: salt.toString('base64'), kdf: this.kdf,
      attempts: { failures: 0, at: 0 }, ...this.#wrapSecrets(uk, rk, secrets, this.record.deviceId) };
    await this.#save();
    zero(made.dk); zero(uk); if (pk) zero(pk);
  }

  /** Sets, changes or (with an empty `passcode`) removes the passcode. The old one is checked first. */
  async setPasscode(passcode, { current = '' } = {}) {
    const keys = this.#need();
    if (this.record.passcode) {
      const check = await this.#derive(current);
      let ok = true;
      try { zero(open(check, Buffer.from(this.record.secrets, 'base64'), secretsAd(this.record.deviceId))); } catch { ok = false; }
      zero(check);
      if (!ok) throw sealError('passcode', 'That passcode is not right');
    }
    if (!this.record.dk && !passcode) throw sealError('passcode-required', 'This computer has no protected key store, so a passcode is required');
    // The recovery entry wraps the same secrets, so it stays as it is; only the unlock entry is re-wrapped.
    const salt = random(sodium.crypto_pwhash_SALTBYTES);
    const pk = passcode ? stretch(passcode, salt, this.kdf) : null;
    const dk = await this.#loadDk();
    const uk = unlockKeyFrom(dk, pk);
    const body = Buffer.concat([keys.ak, keys.dmk, keys.rk]);
    this.record = { ...this.record, passcode: !!passcode, salt: salt.toString('base64'), kdf: this.kdf, attempts: { failures: 0, at: 0 },
      secrets: seal(uk, body, secretsAd(this.record.deviceId)).toString('base64') };
    await this.#save();
    zero(dk); zero(uk); zero(body); if (pk) zero(pk);
  }

  /**
   * A new recovery key; the old key stops working. Both entries hold it (vault headers are wrapped under it too), so
   * the passcode is checked and the unlock entry is re-wrapped as well. `rewrap` (an async function making a recoveryRewrap plan) gives every
   * vault header the new key around the key-file write, so a missing vault stops the change before anything is written
   * and a crash never leaves a key that opens less. Returns the key text and any folders still on the old key.
   */
  async regenerateRecovery({ current = '', rewrap = null } = {}) {
    const keys = this.#need();
    const uk = await this.#derive(current);
    try { zero(open(uk, Buffer.from(this.record.secrets, 'base64'), secretsAd(this.record.deviceId))); } catch {
      zero(uk); throw sealError('passcode', 'That passcode is not right');
    }
    const rk = random(32);
    const next = { ak: keys.ak, dmk: keys.dmk, rk };
    let plan = null;
    try {
      plan = rewrap ? await rewrap() : null;
      await plan?.add(rk);
      this.record = { ...this.record, ...this.#wrapSecrets(uk, rk, next, this.record.deviceId) };
      await this.#save();
    } catch (error) { zero(uk); zero(rk); plan?.forget(); throw error; }
    zero(uk); zero(keys.rk); keys.rk = Buffer.from(rk);
    const left = plan ? await plan.finish(rk) : [];
    const text = recoveryText.encode(rk); zero(rk);
    return { recoveryKey: text, left };
  }

  /** Zeroes the keys in memory. Callers flush writes and close vaults first. */
  lock() {
    if (!this.keys) return;
    zero(this.keys.ak); zero(this.keys.dmk); zero(this.keys.rk);
    this.keys = null;
  }
}

module.exports = { Keyring, DELAYS_MS, FILE };
