'use strict';
/**
 * Owner-only files on every platform, for the private stores (API keys, shared-vault keys and
 * folders, checkpoints, skill approvals).
 *
 * macOS and Linux: mode 0600, checked on the opened file, as before.
 *
 * Windows has no mode bits (Node reports 0666 or 0444 whatever the ACL says), so privacy is the
 * file's own DACL. Integra sets it on every private file it writes, before the file takes its
 * name: protected (nothing inherited from the folder) and granting access only to the current
 * user and SYSTEM. Every read checks it again — the owner is the user (or Administrators, who
 * can take any file anyway, like root), the DACL is protected, and every allow entry names only
 * the user, SYSTEM, Administrators or the owner — so a store copied in, or loosened later, is
 * refused as on macOS.
 * A checked file is remembered by inode and change time (NTFS updates it when the ACL changes).
 * So is one Integra has just written that way (placePrivate): once its DACL is owner-only, only
 * the user, SYSTEM or Administrators could change it, and a change moves the change time.
 */
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');

// SYSTEM, the owner, and Administrators — who can take any file anyway, as root can a 0600 one.
const TRUSTED = new Set(['SY', 'S-1-5-18', 'OW', 'BA', 'S-1-5-32-544']);
const ADMINISTRATORS = new Set(['BA', 'S-1-5-32-544']);
const verified = new Map();
let sid = null;

const system32 = name => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name);
const run = (file, args, env) => new Promise((resolve, reject) =>
  execFile(file, args, { windowsHide: true, timeout: 60000, env: env ? { ...process.env, ...env } : undefined },
    (error, stdout, stderr) => error ? reject(new Error(`${path.basename(file)}: ${String(stderr || error.message).trim().slice(0, 300)}`)) : resolve(stdout)));

async function userSid() {
  if (!sid) {
    const found = /"(S-1-[0-9-]+)"/.exec(await run(system32('whoami.exe'), ['/user', '/fo', 'csv', '/nh']));
    if (!found) throw new Error('Could not read the current user’s security identifier');
    sid = found[1];
  }
  return sid;
}

/** Whether a security descriptor (SDDL) keeps a file to `user`. Pure, so it is tested anywhere. */
function ownerOnly(sddl, user) {
  // SDDL writes a machine's built-in Administrator and Guest accounts as LA and LG, not by SID.
  const me = new Set([user, ...(/-500$/.test(user) ? ['LA'] : []), ...(/-501$/.test(user) ? ['LG'] : [])]);
  const owner = /O:(.+?)(?=[GDS]:|$)/.exec(sddl)?.[1];
  const dacl = /D:([A-Z]*)((?:\([^)]*\))*)/.exec(sddl);
  if (!owner || (!me.has(owner) && !ADMINISTRATORS.has(owner)) || !dacl || !dacl[1].includes('P')) return false;
  const aces = [...dacl[2].matchAll(/\(([^)]*)\)/g)].map(m => m[1].split(';'));
  if (!aces.length || aces.some(ace => ace.length < 6)) return false;
  // ace_type;ace_flags;rights;object_guid;inherit_object_guid;account_sid — deny entries only narrow access.
  return aces.every(([type, , , , , trustee]) => !/^(A|OA|XA|ZA)$/.test(type) || me.has(trustee) || TRUSTED.has(trustee));
}

/** Whether the private file at `file` (already opened; `stat` from its handle) is owner-only. */
async function isPrivate(file, stat, platform = process.platform) {
  if (platform !== 'win32') return !(stat.mode & 0o077);
  const key = `${stat.ino}:${stat.ctimeMs}`;
  if (verified.get(file) === key) return true;
  const sddl = (await run(system32('WindowsPowerShell\\v1.0\\powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '(Get-Acl -LiteralPath $env:INTEGRA_ACL_PATH).Sddl'],
    { INTEGRA_ACL_PATH: file, PSModulePath: system32('WindowsPowerShell\\v1.0\\Modules') })).trim();
  // The path must still name the file that was opened, or the ACL read was of another one.
  const now = await fs.stat(file);
  if (now.ino !== stat.ino || !ownerOnly(sddl, await userSid())) return false;
  verified.set(file, key);
  return true;
}

/** Give a just-written private file its owner-only ACL (Windows); POSIX files are created 0600. */
async function makePrivate(file, platform = process.platform) {
  if (platform !== 'win32') return;
  // Reset first: /grant:r replaces only the named accounts' entries, and any other explicit one must go.
  await run(system32('icacls.exe'), [file, '/reset', '/Q']);
  await run(system32('icacls.exe'), [file, '/inheritance:r', '/grant:r', `*${await userSid()}:F`, '*S-1-5-18:F', '/Q']);
}

/**
 * Give a private temp file (already made private) its name, and remember it as checked: without this
 * the next read would start PowerShell to read back the ACL Integra has just set — once per write of
 * every shared-vault store, which made a permission change take tens of seconds on Windows.
 */
async function placePrivate(temp, file, platform = process.platform) {
  await fs.rename(temp, file);
  if (platform !== 'win32') return;
  const stat = await fs.stat(file);
  verified.set(file, `${stat.ino}:${stat.ctimeMs}`);
}

module.exports = { isPrivate, makePrivate, placePrivate, ownerOnly };
