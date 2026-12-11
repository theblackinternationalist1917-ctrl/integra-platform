'use strict';
/*
 * The app's one holder of keys (plan 06 §5.1, §5.5): a `Keyring` plus the two things the rest of the app
 * needs from it, opening or making a sealed vault with the right keys and locking everything at once.
 * Keys stay in this process; callers get backends and plain status, never key bytes (`backendKeys` is for
 * main-process code that builds a `SealedBackend`).
 *
 * Locking runs the registered hooks first (flush writes, close vaults, stop the engine), then zeroes the
 * keys. A hook that fails does not stop the lock: keys are always zeroed.
 */
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Keyring } = require('./keyring');
const { SealedBackend } = require('./sealedBackend');
const { isSealedDir } = require('./header');
const { createStore } = require('./store');

class KeyService extends EventEmitter {
  constructor(ring) { super(); this.ring = ring; this.beforeLock = new Set(); this.vaultDirs = null; this.appDir = null; }

  static async create({ dir, protection, ...rest }) { return new KeyService(await Keyring.load({ dir, protection, ...rest })); }

  status() { return this.ring.status(); }

  /** First run. Returns the recovery key text to show once. */
  async setup(options) { const out = await this.ring.setup(options); this.emit('unlocked'); return out; }
  async unlock(options) { await this.ring.unlock(options); this.emit('unlocked'); }
  async unlockWithRecovery(text, options) { await this.ring.unlockWithRecovery(text, options); this.emit('unlocked'); }
  setPasscode(passcode, options) { return this.ring.setPasscode(passcode, options); }
  /** Needs `vaultDirs` (async list of the folders of known vaults) so every sealed vault gets the new recovery key. */
  regenerateRecovery(options) {
    const rewrap = this.vaultDirs ? () => require('./recoveryRewrap').planRewrap(this.vaultDirs, this.backendKeys()) : null;
    return this.ring.regenerateRecovery({ ...options, rewrap });
  }

  /**
   * Register work to finish before the keys go (it may be async). Returns an unregister function. A `required` hook
   * that fails stops the lock and its error reaches the caller: use it where locking would lose unsaved work.
   */
  onBeforeLock(fn, { required = false } = {}) {
    const entry = Object.assign(() => fn(), { required });
    this.beforeLock.add(entry);
    return () => this.beforeLock.delete(entry);
  }

  async lock() {
    if (this.ring.locked) return;
    const hooks = [...this.beforeLock];
    const results = await Promise.allSettled(hooks.map((fn) => Promise.resolve().then(fn)));
    const failed = results.find((r, i) => r.status === 'rejected' && hooks[i].required);
    if (failed) throw failed.reason;
    this.ring.lock();
    this.emit('locked');
  }

  /** The keys a `SealedBackend` is made or opened with. Throws `locked` while locked. */
  backendKeys() {
    return { deviceId: this.ring.deviceId, unlockKey: this.ring.vaultKey, recoveryKey: this.ring.recoveryKey };
  }

  isSealed(dir) { return isSealedDir(dir); }

  /** A sealed store of the app's own data under the app key (sealed/store.js); its calls throw `locked` while locked. */
  appStore(name) {
    if (!this.appDir) throw new Error('No app folder');
    return createStore({ root: path.join(this.appDir, 'sealed', 'app', name), getKey: () => this.ring.appKey });
  }

  /** A new sealed vault in `dir`, with this device's wrap and the recovery wrap. */
  createVault(dir) { return SealedBackend.create(dir, this.backendKeys()); }

  /** Opens the sealed vault in `dir`; on a new Mac the device is added to its header. */
  openVault(dir) {
    const { deviceId, unlockKey } = this.backendKeys();
    return SealedBackend.open(dir, { deviceId, unlockKey });
  }

  /** `recoveryKey` text opens a vault whose header has no wrap for this device or a lost one. */
  openVaultWithRecovery(dir, recoveryKey) {
    const { deviceId, unlockKey } = this.backendKeys();
    return SealedBackend.open(dir, { deviceId, unlockKey, recoveryKey });
  }
}

module.exports = { KeyService, isSealedDir };
