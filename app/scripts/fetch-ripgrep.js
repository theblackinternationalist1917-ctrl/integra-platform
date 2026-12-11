#!/usr/bin/env node
'use strict';
/*
 * ripgrep for the assistant's grep: regular expressions in linear time (no pattern can hang the
 * app) and a whole-vault search in tens of milliseconds. Fetched from the official release,
 * checked against the published SHA-256 of each archive, and joined into one universal binary.
 *
 *   npm run fetch-ripgrep          -> vendor/ripgrep/rg (+ its licences); packaging copies it
 *   npm run fetch-ripgrep -- --windows  -> vendor/ripgrep/rg.exe (x86_64-pc-windows-msvc), on any host
 */
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const VERSION = '15.2.0';
const BASE = `https://github.com/BurntSushi/ripgrep/releases/download/${VERSION}`;
const linux = process.argv.includes('linux');
const ARCHES = linux ? ['x86_64-unknown-linux-musl'] : ['aarch64-apple-darwin', 'x86_64-apple-darwin'];
// Pinned when first fetched (2026-09-25): a release asset replaced later, checksum file and all, is refused.
const PINNED = {
  'x86_64-unknown-linux-musl': '33e15bcf1624b25cdd2a55813a47a2f95dbe126268203e76aa6a585d1e7b149c',
  'aarch64-apple-darwin': '3750b2e93f37e0c692657da574d7019a101c0084da05a790c83fd335bad973e4',
  'x86_64-apple-darwin': 'af7825fcc69a2afc7a7aea55fc9af90e26421d8f20fe59df32e233c0b8a231c1',
};
// From the release's asset digests (GitHub API), 2026-10-04.
const WINDOWS = { arch: 'x86_64-pc-windows-msvc', sha256: '71b2fef860abe467217a538ff31de02f5258807c0129f771846f87bd029aafc5' };
const DEST = path.join(__dirname, '..', 'vendor', 'ripgrep', ...(linux ? ['linux-x64'] : []));

async function download(url) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function fetchWindows() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-rg-'));
  try {
    const name = `ripgrep-${VERSION}-${WINDOWS.arch}`;
    const archive = await download(`${BASE}/${name}.zip`);
    // The Windows checksum files are PowerShell's Get-FileHash output, not `sha256sum`'s: take the hash itself.
    const published = (/\b[0-9a-f]{64}\b/i.exec((await download(`${BASE}/${name}.zip.sha256`)).toString()) || [''])[0].toLowerCase();
    const actual = crypto.createHash('sha256').update(archive).digest('hex');
    if (actual !== published) throw new Error(`${name}.zip: SHA-256 ${actual} does not match the published ${published}`);
    if (actual !== WINDOWS.sha256) throw new Error(`${name}.zip: SHA-256 ${actual} is not the pinned ${WINDOWS.sha256}`);
    fs.writeFileSync(path.join(work, `${name}.zip`), archive);
    // bsdtar reads zip archives: Windows 10+ ships it as tar.exe, macOS as /usr/bin/tar.
    // By full path: under Git Bash a bare `tar` is GNU tar, which cannot read zip.
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar';
    execFileSync(tar, ['-xf', `${name}.zip`], { cwd: work });
    fs.rmSync(DEST, { recursive: true, force: true }); fs.mkdirSync(DEST, { recursive: true });
    fs.copyFileSync(path.join(work, name, 'rg.exe'), path.join(DEST, 'rg.exe'));
    for (const licence of ['UNLICENSE', 'LICENSE-MIT', 'COPYING']) {
      if (fs.existsSync(path.join(work, name, licence))) fs.copyFileSync(path.join(work, name, licence), path.join(DEST, licence));
    }
    fs.writeFileSync(path.join(DEST, 'VERSION'), VERSION + '\n');
    console.log(`${name}.zip  ${(archive.length / 1e6).toFixed(1)} MB  sha256 ${actual}  (matches the release and the pin)`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv.includes('--windows')) fetchWindows().catch(error => { console.error(error.message || error); process.exitCode = 1; });
else (async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-rg-'));
  try {
    const slices = [];
    for (const arch of ARCHES) {
      const name = `ripgrep-${VERSION}-${arch}`;
      const archive = await download(`${BASE}/${name}.tar.gz`);
      const published = (await download(`${BASE}/${name}.tar.gz.sha256`)).toString().trim().split(/\s+/)[0];
      const actual = crypto.createHash('sha256').update(archive).digest('hex');
      if (actual !== published) throw new Error(`${name}.tar.gz: SHA-256 ${actual} does not match the published ${published}`);
      if (actual !== PINNED[arch]) throw new Error(`${name}.tar.gz: SHA-256 ${actual} is not the pinned ${PINNED[arch]}`);
      fs.writeFileSync(path.join(work, `${name}.tar.gz`), archive);
      execFileSync('/usr/bin/tar', ['-xzf', `${name}.tar.gz`], { cwd: work });
      slices.push(path.join(work, name, 'rg'));
      console.log(`${name}.tar.gz  ${(archive.length / 1e6).toFixed(1)} MB  sha256 ${actual}  (matches the release and the pin)`);
    }
    fs.rmSync(DEST, { recursive: true, force: true }); fs.mkdirSync(DEST, { recursive: true });
    if (linux) fs.copyFileSync(slices[0], path.join(DEST, 'rg'));
    else execFileSync('/usr/bin/lipo', ['-create', ...slices, '-output', path.join(DEST, 'rg')]);
    fs.chmodSync(path.join(DEST, 'rg'), 0o755);
    const unpacked = path.join(work, `ripgrep-${VERSION}-${ARCHES[0]}`);
    for (const licence of ['UNLICENSE', 'LICENSE-MIT', 'COPYING']) {
      if (fs.existsSync(path.join(unpacked, licence))) fs.copyFileSync(path.join(unpacked, licence), path.join(DEST, licence));
    }
    fs.writeFileSync(path.join(DEST, 'VERSION'), VERSION + '\n');
    console.log(DEST, linux ? 'Linux x64' : execFileSync('/usr/bin/lipo', ['-archs', path.join(DEST, 'rg')]).toString().trim(),
      '·', execFileSync(path.join(DEST, 'rg'), ['--version']).toString().split('\n')[0]);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
})().catch(error => { console.error(error.message || error); process.exitCode = 1; });
