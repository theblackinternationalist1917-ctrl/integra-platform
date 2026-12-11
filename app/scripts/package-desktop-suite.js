'use strict';

const fs = require('node:fs/promises');
const { join, extname } = require('node:path');
const { tmpdir } = require('node:os');
const { desktopSuite } = require('../src/main/desktopEditions');
const { SUITE_FORMAT, pinDesktopSuite, verifyDesktopSuiteRelease } = require('../src/main/desktopSuiteRelease');
const { readPrivateJson } = require('../src/main/collab/privateFile');
const { CasStore } = require('../src/kernel/mesh/cas');
const { createPackage, exportArchive } = require('../src/kernel/mesh/package');

async function packageDesktopSuite({ suite, rendererDir, cas, identity, appVersion }) {
  const { id, entries } = desktopSuite(suite);
  const { publicKey, secretKey } = identity || {};
  if (typeof publicKey !== 'string' || !/^[0-9a-f]{64}$/.test(publicKey)
      || typeof secretKey !== 'string' || !/^[0-9a-f]{128}$/.test(secretKey)
      || secretKey.slice(64) !== publicKey) {
    throw new Error('Invalid desktop suite signing identity');
  }
  if (typeof appVersion !== 'string' || !appVersion.trim()) throw new Error('App version is required');
  const pins = { [id]: pinDesktopSuite(rendererDir, id) };
  const files = Object.fromEntries(await Promise.all(entries.map(async file =>
    [file, await fs.readFile(join(rendererDir, 'js', file))])));
  const release = await createPackage({
    cas, identity: { publicKey, secretKey }, kind: 'module', id: 'integra.desktop.' + id,
    title: 'Integra ' + id[0].toUpperCase() + id.slice(1), files, originScope: 'commons',
    meta: { desktopSuite: { format: SUITE_FORMAT, appVersion } },
    dependencies: [], publicCommons: true,
  });
  verifyDesktopSuiteRelease(release.manifest, { appVersion, pins });
  return release;
}

async function main(args) {
  const [suite, output, signingFile] = args;
  if (args.length !== 3 || !output || extname(output) !== '.integra' || !signingFile) {
    throw new Error('Usage: node app/scripts/package-desktop-suite.js <productivity|community> <new-output.integra> <private-signing-identity.json>');
  }
  const identity = await readPrivateJson(signingFile, 'desktop suite signing identity', 4096);
  const root = await fs.mkdtemp(join(tmpdir(), 'integra-desktop-suite-'));
  try {
    const cas = await new CasStore(root).open();
    const { manifest, manifestHash } = await packageDesktopSuite({
      suite, cas, identity, rendererDir: join(__dirname, '..', 'src', 'renderer'),
      appVersion: require('../package.json').version,
    });
    await fs.writeFile(output, await exportArchive(manifest, cas), { flag: 'wx' });
    console.log(manifestHash);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { packageDesktopSuite };
