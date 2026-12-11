'use strict';

const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { CHUNK_SIZE, hashPlaintext } = require('../kernel/mesh/cas');
const { verifyPackageManifest } = require('../kernel/mesh/package');
const { desktopSuite } = require('./desktopEditions');

const SUITE_FORMAT = 'integra.desktop-suite.preview/1';
const HASH = /^[0-9a-f]{64}$/;

function pinDesktopSuite(rendererDir, suite) {
  return Object.fromEntries(desktopSuite(suite).entries.map(file => {
    const bytes = readFileSync(join(rendererDir, 'js', file));
    if (!bytes.length || bytes.length > CHUNK_SIZE) throw new Error('Invalid desktop suite entry size: ' + file);
    return [file, { size: bytes.length, plaintextHash: hashPlaintext(bytes) }];
  }));
}

function verifyDesktopSuiteRelease(manifest, { appVersion, pins }) {
  verifyPackageManifest(manifest);
  const suite = typeof manifest.id === 'string' ? manifest.id.slice('integra.desktop.'.length) : null;
  const release = manifest.meta?.desktopSuite;
  if (manifest.kind !== 'module' || manifest.originScope !== 'commons' || manifest.id !== `integra.desktop.${suite}`
      || release?.format !== SUITE_FORMAT || release.appVersion !== appVersion
      || !Array.isArray(manifest.dependencies) || manifest.dependencies.length) {
    throw new Error('Incompatible desktop suite release');
  }
  const { entries } = desktopSuite(suite);
  const pinned = pins?.[suite];
  if (!pinned || entries.length !== manifest.files.length) throw new Error('Unexpected desktop suite files');
  const files = new Map(manifest.files.map(file => [file.path, file]));
  for (const path of entries) {
    const file = files.get(path);
    const pin = pinned[path];
    const chunk = file?.chunks?.[0];
    if (!file || !pin || file.size !== pin.size || file.plaintextHash !== pin.plaintextHash
        || typeof file.keyHex !== 'string' || !HASH.test(file.keyHex)
        || !Array.isArray(file.chunks) || file.chunks.length !== 1 || chunk?.index !== 0
        || typeof chunk.cipherHash !== 'string' || !HASH.test(chunk.cipherHash)
        || chunk.plainBytes !== file.size || chunk.cipherBytes !== file.size + 40) {
      throw new Error('Desktop suite file does not match host build: ' + path);
    }
  }
  return suite;
}

module.exports = { pinDesktopSuite, verifyDesktopSuiteRelease, SUITE_FORMAT };
