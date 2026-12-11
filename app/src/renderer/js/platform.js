/**
 * The platform's own words where Integra names the system: macOS keeps Finder (and "this Mac"
 * for Apple Intelligence's host), Windows says File Explorer, Linux "file manager". Everything
 * else reads "this computer" on every platform, as the macOS and Linux builds do.
 */
const named = globalThis.integra?.platform || globalThis.launcher?.platform;
export const PLATFORM = named || (/Mac/.test(globalThis.navigator?.platform || '') ? 'darwin'
  : /Win/.test(globalThis.navigator?.platform || '') ? 'win32' : 'linux');
export const MAC = PLATFORM === 'darwin';
export const WIN = PLATFORM === 'win32';
/** "this Mac" / "this computer". */
export const HERE = MAC ? 'this Mac' : 'this computer';
export const REVEAL = MAC ? 'Reveal in Finder' : WIN ? 'Show in File Explorer' : 'Reveal in file manager';
export const REVEAL_FOLDER = MAC ? 'Reveal folder in Finder' : WIN ? 'Show folder in File Explorer' : 'Reveal folder in file manager';
export const SHOW = MAC ? 'Show in Finder' : WIN ? 'Show in File Explorer' : 'Show in file manager';
/** A literal label for macOS, another elsewhere: `k('⇧⌘N', 'Ctrl+Shift+N')`. */
export const k = (mac, other) => (MAC ? mac : other);
