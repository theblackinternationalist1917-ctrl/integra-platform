'use strict';
/** Lazy OS-backed protection: merely opening Settings never reads a Keychain secret. */
function osCredentialProtection({ storage = () => require('electron').safeStorage, platform = process.platform,
  ready = () => require('electron').app.whenReady() } = {}) {
  const unready = error => /is temporarily unavailable|Secure credential storage is unavailable/i.test(String(error?.message || error));
  async function available() {
    // IPC registration starts collaboration before the ready event. Do not treat that
    // normal boot interval as a Keychain failure, even on a slow cold launch.
    await ready();
    const s = storage();
    const backend = s.getSelectedStorageBackend?.();
    const linuxReady = platform === 'linux' && ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(backend)
      && s.isEncryptionAvailable();
    if (platform === 'linux' ? !linuxReady : backend === 'basic_text' || !await s.isAsyncEncryptionAvailable())
      throw new Error('Secure credential storage is unavailable. Unlock your system key store and try again.');
    return s;
  }
  return {
    async encrypt(value) {
      const s = await available();
      return (platform === 'linux' ? s.encryptString(value) : await s.encryptStringAsync(value)).toString('base64');
    },
    async decrypt(value) {
      const encrypted = Buffer.from(value, 'base64');
      try {
        const s = await available();
        return platform === 'linux' ? s.decryptString(encrypted) : (await s.decryptStringAsync(encrypted)).result;
      }
      catch (error) {
        // Electron 44 retains an unavailable async Keychain provider for the whole process.
        // Its synchronous macOS API reads the same OS-protected v10 key independently,
        // allowing Keychain's access prompt to recover without discarding the vault identity.
        const s = storage();
        if (platform !== 'darwin' || !unready(error) || encrypted.subarray(0, 3).toString() !== 'v10'
          || !s.isEncryptionAvailable()) throw error;
        return s.decryptString(encrypted);
      }
    },
  };
}
module.exports = { osCredentialProtection };
