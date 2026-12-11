'use strict';
/*
 * The vault header, `integra-vault.json`: plain JSON that names nothing. It holds the vault id and
 * the wraps of the vault base key (VBK): one per device (under that device's unlock key) and one
 * under the recovery key. Opening a vault unwraps the VBK from the entry that fits.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeDurable } = require('../jsonFile');
const { random, seal, open, sealError } = require('./crypto');

const FORMAT = 'integra-sealed-vault';
const VERSION = 1;
const READER = 1; // the newest header version this build reads
const HEADER_FILE = 'integra-vault.json';

const README = `This is an encrypted Integra vault.

Its files are sealed, and only Integra can read them. Open the folder with Integra.
If Integra is not available, the format is documented in docs/ENCRYPTED_VAULT_FORMAT.md of the
Integra source, with a standalone recovery tool (tools/integra-unseal) that needs the recovery key.
`;

const wrapAd = (vaultId) => Buffer.from(`integra/vbk/${vaultId}`);

function checkHeader(h) {
  if (!h || h.format !== FORMAT || !Number.isInteger(h.version) || !/^[0-9a-f]{32}$/.test(h.vaultId || '') || !Array.isArray(h.wraps)) {
    throw sealError('format', 'This folder does not hold an Integra vault header');
  }
  if ((h.minReader || 1) > READER) throw sealError('newer', 'Made by a newer Integra — update to open it');
  return h;
}

async function readHeader(dir) {
  let text;
  try { text = await fs.readFile(path.join(dir, HEADER_FILE), 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') throw sealError('missing', 'No vault header here');
    throw error;
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch { throw sealError('format', 'The vault header cannot be read'); }
  return checkHeader(parsed);
}

const writeHeader = (dir, header) => writeDurable(path.join(dir, HEADER_FILE), `${JSON.stringify(header, null, 2)}\n`, { mode: 0o644 });

/** A new vault folder's header and README. Returns `{ header, vbk }`. */
async function createHeader(dir, { deviceId, unlockKey, recoveryKey, vbk = random(32), vaultId = random(16).toString('hex'), now = new Date() }) {
  await fs.mkdir(dir, { recursive: true });
  const header = {
    format: FORMAT, version: VERSION, minReader: 1, vaultId, created: now.toISOString(),
    cipher: 'xchacha20poly1305-ietf', chunkSize: 65536,
    wraps: [
      { device: deviceId, kind: 'device', box: seal(unlockKey, vbk, wrapAd(vaultId)).toString('base64') },
      { device: null, kind: 'recovery', box: seal(recoveryKey, vbk, wrapAd(vaultId)).toString('base64') },
    ],
  };
  await writeDurable(path.join(dir, 'README.txt'), README, { mode: 0o644 });
  await writeHeader(dir, header);
  return { header, vbk };
}

/** The VBK, from this device's wrap under `unlockKey`, or from the recovery wrap under `recoveryKey`. */
function unwrap(header, { deviceId, unlockKey, recoveryKey }) {
  const ad = wrapAd(header.vaultId);
  const attempts = [];
  if (unlockKey) attempts.push(...header.wraps.filter((w) => w.kind === 'device' && w.device === deviceId).map((w) => [w, unlockKey]));
  if (recoveryKey) attempts.push(...header.wraps.filter((w) => w.kind === 'recovery').map((w) => [w, recoveryKey]));
  for (const [wrap, key] of attempts) {
    try { return open(key, Buffer.from(wrap.box, 'base64'), ad); } catch { /* try the next entry */ }
  }
  throw sealError('locked', 'This vault cannot be opened with that key');
}

/** Add or replace this device's wrap (after opening with the recovery key on a new Mac). */
async function addDevice(dir, header, { deviceId, unlockKey, vbk }) {
  const wraps = header.wraps.filter((w) => !(w.kind === 'device' && w.device === deviceId));
  wraps.push({ device: deviceId, kind: 'device', box: seal(unlockKey, vbk, wrapAd(header.vaultId)).toString('base64') });
  const next = { ...header, wraps };
  await writeHeader(dir, next);
  return next;
}

/** Re-wrap the recovery entry under a new recovery key (the old key then stops working). */
async function replaceRecovery(dir, header, { recoveryKey, vbk }) {
  const wraps = header.wraps.filter((w) => w.kind !== 'recovery');
  wraps.push({ device: null, kind: 'recovery', box: seal(recoveryKey, vbk, wrapAd(header.vaultId)).toString('base64') });
  const next = { ...header, wraps };
  await writeHeader(dir, next);
  return next;
}

/** Add a recovery wrap under `recoveryKey` beside the existing ones (both keys then open the vault), until the old ones are dropped. */
async function addRecovery(dir, header, { recoveryKey, vbk }) {
  const box = seal(recoveryKey, vbk, wrapAd(header.vaultId)).toString('base64');
  const next = { ...header, wraps: [...header.wraps, { device: null, kind: 'recovery', box }] };
  await writeHeader(dir, next);
  return next;
}

/** Whether `dir` is a sealed vault (it has a vault header file). A missing folder is not one. */
async function isSealedDir(dir) {
  try { return (await fs.stat(path.join(dir, HEADER_FILE))).isFile(); } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
}

module.exports = { addRecovery, FORMAT, VERSION, HEADER_FILE, isSealedDir, readHeader, createHeader, unwrap, addDevice, replaceRecovery };
