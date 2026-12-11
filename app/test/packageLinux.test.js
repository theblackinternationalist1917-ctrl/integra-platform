'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { elf, configuration } = require('../scripts/package-linux');
const { runtimeModules, pruneNative } = require('../scripts/package-common');
const { withLinuxBuilder } = require('../scripts/linux-builder');

test('packaging requires x64 Linux ELF and retains the Linux collaboration addon', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-linux-package-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'binary'), bytes = Buffer.alloc(20);
  bytes.set([127, 69, 76, 70, 2, 1]); bytes.writeUInt16LE(62, 18); fs.writeFileSync(file, bytes);
  assert.equal(elf(file), true); bytes.writeUInt16LE(183, 18); fs.writeFileSync(file, bytes);
  assert.throws(() => elf(file), /Linux x64 ELF/);
  const modules = runtimeModules(); assert.ok(!modules.includes('electron-builder') && modules.includes('mammoth'));
  const prebuilds = path.join(root, 'addon/prebuilds');
  for (const name of ['linux-x64', 'darwin-arm64']) {
    fs.mkdirSync(path.join(prebuilds, name), { recursive: true });
    fs.writeFileSync(path.join(prebuilds, name, 'module.node'), 'x'); fs.writeFileSync(path.join(prebuilds, name, 'module.bare'), 'x');
  }
  pruneNative(root, 'x64', 'linux');
  assert.deepEqual(fs.readdirSync(prebuilds), ['linux-x64']);
  assert.deepEqual(fs.readdirSync(path.join(prebuilds, 'linux-x64')), ['module.node']);
});

test('Linux metadata requires Bubblewrap, desktop associations and a sandboxed launcher', () => {
  const config = configuration('/tmp/output', '44.4.5');
  assert.ok(config.deb.depends.includes('bubblewrap'));
  assert.equal(config.asar, false); assert.deepEqual(config.appImage.executableArgs, []);
  assert.equal(config.fileAssociations[0].ext, 'integraplan');
  const launch = fs.readFileSync(path.join(__dirname, '../build/linux/AppRun'), 'utf8');
  assert.match(launch, /exec "\$APPDIR\/integra" "\$@"/);
  assert.ok(!/^exec.*--no-sandbox/m.test(launch));
});

test('the pinned adapter replaces AppRun, keeps whole-file checksums and restores builder methods', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-builder-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const extra = require('fs-extra'), updates = require('app-builder-lib/out/targets/differentialUpdateInfoBuilder');
  const write = extra.writeFile, blockmap = updates.appendBlockmap;
  const dir = path.join(root, '__appImage-x64'); fs.mkdirSync(dir);
  const launcher = path.join(__dirname, '../build/linux/AppRun');
  const result = await withLinuxBuilder(root, launcher, async () => {
    await extra.writeFile(path.join(dir, 'AppRun'), '#!/usr/bin/env bash\nHAVE_NO_SANDBOX=0\n');
    assert.equal(fs.readFileSync(path.join(dir, 'AppRun'), 'utf8'), fs.readFileSync(launcher, 'utf8'));
    const image = path.join(root, 'test.AppImage'); fs.writeFileSync(image, 'fixture');
    return updates.appendBlockmap(image);
  });
  assert.equal(result.size, 7); assert.equal(result.sha512, require('node:crypto').createHash('sha512').update('fixture').digest('base64'));
  assert.equal(extra.writeFile, write); assert.equal(updates.appendBlockmap, blockmap);
});
