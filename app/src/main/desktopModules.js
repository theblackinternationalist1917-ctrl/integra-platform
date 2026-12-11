'use strict';

const { join } = require('node:path');
const { mountModule, validateManifest } = require('./declarativeHost.mjs');
const { readPrivateJson, writePrivateJson, serialQueue } = require('./collab/privateFile');
const { capture, assertCurrent } = require('./vaultBoundary');
const { verifyPackageManifest, readPackageFiles } = require('../kernel/mesh/package');
const { commonsApprovals } = require('./commonsApprovals');

function registerDesktopModules({ ipcMain, kernel, getVault }) {
  const file = join(kernel.dataDir, 'desktop-modules.json');
  const serialize = serialQueue();
  const load = () => readPrivateJson(file, 'installed modules');
  const refreshApprovals = commonsApprovals(kernel.dataDir);

  async function requireApproval(hash) {
    const approval = await refreshApprovals();
    if (!approval || approval.expiresAt <= Date.now() || !approval.approved.includes(hash)) {
      throw new Error('This release needs current Commons maintainer approval');
    }
  }

  async function install(hash) {
    const entry = kernel.commons.entries.get(hash);
    if (!entry || entry.manifest.kind !== 'module') throw new Error('Module not found in Commons');
    const { manifest: pkg } = entry;
    if (verifyPackageManifest(pkg) !== hash) throw new Error('Module digest mismatch');
    await requireApproval(hash);
    const [descriptor] = pkg.files;
    if (pkg.files.length !== 1 || descriptor.path !== 'module.json'
        || !Number.isSafeInteger(descriptor.size) || descriptor.size < 1 || descriptor.size > 16384
        || descriptor.chunks?.length !== 1 || !descriptor.keyHex) {
      throw new Error('A declarative module must contain only module.json (up to 16 KiB)');
    }
    const peers = [...kernel.networks.remoteSeeds.values()].map(seed => seed.client.asFetchPeer());
    const files = await readPackageFiles(pkg, kernel.cas, { peers });
    if (files['module.json'].length !== descriptor.size) throw new Error('Module size mismatch');
    const manifest = validateManifest(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files['module.json'])));
    const saved = await load();
    if (saved[manifest.id] && saved[manifest.id].hash !== hash) throw new Error('Another release of this module is installed');
    await requireApproval(hash);
    saved[manifest.id] = { manifest, hash, enabled: true };
    await writePrivateJson(file, saved);
    return { name: manifest.name || manifest.id };
  }

  function use(id, action) {
    const vault = getVault(), owner = capture(vault);
    const guard = () => assertCurrent(vault, owner);
    return serialize(async () => {
      const saved = (await load())[id];
      if (!saved?.enabled || saved.manifest.id !== id) throw new Error('Module is disabled or unavailable');
      if ((await refreshApprovals())?.revoked.includes(saved.hash)) throw new Error('Module release is revoked');
      const store = {
        create: (path, bytes) => { guard(); return vault.create(path, bytes, { guard }); },
        async read(path) {
          guard();
          try {
            const item = await vault.read(path);
            guard();
            return item.content;
          } catch (error) {
            guard();
            if (error.code === 'ENOENT') return null;
            throw error;
          }
        },
      };
      return action(mountModule(saved.manifest, store, () => true));
    });
  }
  ipcMain.handle('modules:list', () => serialize(async () => {
    const approval = await refreshApprovals();
    return Object.values(await load()).map(({ manifest, enabled, hash }) => ({
      id: manifest.id, name: manifest.name || manifest.id, fields: manifest.record.fields,
      enabled: enabled && !approval?.revoked.includes(hash), revoked: Boolean(approval?.revoked.includes(hash)),
    }));
  }));
  ipcMain.handle('modules:setEnabled', (_event, id, enabled) => serialize(async () => {
    const saved = await load();
    if (!Object.hasOwn(saved, id) || typeof enabled !== 'boolean') throw new Error('Invalid module selection');
    if (enabled && (await refreshApprovals())?.revoked.includes(saved[id].hash)) throw new Error('Module release is revoked');
    saved[id].enabled = enabled;
    await writePrivateJson(file, saved);
  }));
  ipcMain.handle('modules:create', (_event, id, values) => use(id, module => module.create(values)));
  ipcMain.handle('modules:read', (_event, id, recordId) => use(id, module => module.read(recordId)));
  return {
    install: hash => serialize(() => install(hash)),
    acceptApprovals: snapshot => serialize(() => refreshApprovals.acceptMirror(snapshot)),
  };
}

module.exports = { registerDesktopModules };
