'use strict';
/**
 * Private-file fixtures for the store tests, on each platform's own terms: mode 0600/0644 on
 * macOS and Linux; on Windows the owner-only ACL Integra sets (privateAcl.js), and a grant to
 * Everyone to make a file not private. Not a test file itself (no `.test.js`).
 */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { isPrivate, makePrivate } = require('../src/main/privateAcl');
const WIN = process.platform === 'win32';

async function assertPrivate(file) {
  const stat = await fs.stat(file);
  if (WIN) assert.equal(await isPrivate(file, stat), true, `${path.basename(file)} has an owner-only ACL`);
  else assert.equal(stat.mode & 0o777, 0o600);
}
/** Folders are 0700 on POSIX; on Windows they sit in the per-user profile and only files are checked. */
async function assertPrivateDir(dir) {
  if (!WIN) assert.equal((await fs.stat(dir)).mode & 0o777, 0o700);
}
async function tighten(file) { await fs.chmod(file, 0o600); await makePrivate(file); }
async function loosen(file) {
  if (!WIN) return fs.chmod(file, 0o644);
  execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe'), [file, '/grant', '*S-1-1-0:R', '/Q']);
}
async function writePrivate(file, data) { await fs.writeFile(file, data, { mode: 0o600 }); await makePrivate(file); }
module.exports = { assertPrivate, assertPrivateDir, tighten, loosen, writePrivate };
