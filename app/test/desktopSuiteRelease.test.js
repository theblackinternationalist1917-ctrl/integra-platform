'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');
const { packageDesktopSuite } = require('../scripts/package-desktop-suite');
const { desktopSuite } = require('../src/main/desktopEditions');
const { pinDesktopSuite, verifyDesktopSuiteRelease } = require('../src/main/desktopSuiteRelease');
const { writePrivateJson } = require('../src/main/collab/privateFile');
const { CasStore } = require('../src/kernel/mesh/cas');
const { generateIdentity } = require('../src/kernel/mesh/crypto');
const { createPackage, importArchive, readPackageFiles } = require('../src/kernel/mesh/package');

const run = promisify(execFile);
const rendererDir = join(__dirname, '..', 'src', 'renderer');
const appVersion = require('../package.json').version;

async function scratch(t) {
  const root = await fs.mkdtemp(join(tmpdir(), 'integra-suite-release-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('the release command exports both desktop suites with exactly the host-pinned files', async t => {
  const root = await scratch(t);
  const signingFile = join(root, 'publisher.json');
  const { publicKey, secretKey } = generateIdentity();
  await writePrivateJson(signingFile, { publicKey, secretKey });
  const cas = await new CasStore(join(root, 'import-cas')).open();
  const command = join(__dirname, '..', 'scripts', 'package-desktop-suite.js');
  for (const suite of ['productivity', 'community']) {
    const archive = join(root, suite + '.integra');
    const args = [command, suite, archive, signingFile];
    const { stdout } = await run(process.execPath, args);
    const bytes = await fs.readFile(archive);
    const { manifest, manifestHash } = await importArchive(bytes, cas);
    const pins = { [suite]: pinDesktopSuite(rendererDir, suite) };
    assert.equal(stdout.trim(), manifestHash);
    assert.equal(manifest.id, 'integra.desktop.' + suite);
    assert.equal(manifest.signer, publicKey);
    assert.equal(manifest.originScope, 'commons');
    assert.deepEqual(manifest.dependencies, []);
    assert.equal(verifyDesktopSuiteRelease(manifest, { appVersion, pins }), suite);
    assert.throws(() => verifyDesktopSuiteRelease(manifest, { appVersion: '0.0.0', pins }), /Incompatible/);
    const files = await readPackageFiles(manifest, cas);
    const { entries } = desktopSuite(suite);
    assert.deepEqual(Object.keys(files).sort(), [...entries].sort());
    for (const file of entries) assert.deepEqual(files[file], await fs.readFile(join(rendererDir, 'js', file)));
    await assert.rejects(run(process.execPath, args), /EEXIST/);
    assert.deepEqual(await fs.readFile(archive), bytes);
  }
});

test('the release verifier rejects a signed changed entry and a signed extra entry', async t => {
  const root = await scratch(t);
  const cas = await new CasStore(root).open();
  const suite = 'productivity';
  const identity = generateIdentity();
  const { manifest } = await packageDesktopSuite({ suite, rendererDir, cas, identity, appVersion });
  const { kind, id, title, meta, originScope } = manifest;
  const pins = { [suite]: pinDesktopSuite(rendererDir, suite) };
  const files = await readPackageFiles(manifest, cas);
  const [entry] = desktopSuite(suite).entries;
  const changed = Buffer.from(files[entry]);
  changed[0] ^= 1;
  const makeRelease = changedFiles => createPackage({ cas, identity, kind, id, title, meta, originScope, files: changedFiles });
  const altered = await makeRelease({ ...files, [entry]: changed });
  assert.throws(() => verifyDesktopSuiteRelease(altered.manifest, { appVersion, pins }), /does not match host build/);
  const extra = await makeRelease({ ...files, 'extra.js': 'export {};' });
  assert.throws(() => verifyDesktopSuiteRelease(extra.manifest, { appVersion, pins }), /Unexpected desktop suite files/);
});
