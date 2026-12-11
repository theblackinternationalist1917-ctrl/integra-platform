'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { assertCurrent } = require('../vaultBoundary');
const { MAX_SOURCE } = require('./files');
async function snapshot(vault, owner, paths, kind, shared = null) {
  let total = 0;
  const read = async rel => { assertCurrent(vault, owner); const bytes = await vault.readBytes(rel); assertCurrent(vault, owner); total += bytes.length; if (total > MAX_SOURCE) throw new Error('Network drops are limited to 5 MB'); return bytes; };
  const nodes = new Map();
  const walk = list => { for (const n of list) { if (n.path.split('/').some(part => part.startsWith('.'))) continue; nodes.set(n.path, n); if (n.children) walk(n.children); } };
  walk(await vault.tree()); assertCurrent(vault, owner);
  if (paths.some(p => !nodes.has(p))) throw new Error('A dragged file moved or is no longer available');
  if (kind === 'vault-template' && shared && paths.length === 1) {
    // On demand (content.js): a folder, or a package file, becomes a reference; the bytes stay in this device's store.
    const content = require('./content'), rel = paths[0], title = path.basename(rel).replace(/\.integravault$/i, '');
    let snap = null;
    if (nodes.get(rel).kind === 'dir') {
      const s = content.snapshotter(shared), prefix = rel + '/';
      for (const n of nodes.values()) if (n.kind !== 'dir' && n.path.startsWith(prefix)) {
        assertCurrent(vault, owner);
        await s.add({ path: n.path.slice(prefix.length), copy: temp => vault.copyOut(n.path, temp) });
      }
      snap = await s.finish();
    } else if (/\.integravault$/i.test(rel)) {
      const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-network-drop-')), copy = path.join(scratch, 'template.integravault');
      try { await vault.copyOut(rel, copy); snap = await content.snapshotPackage(shared, copy); }
      catch (e) { if (e.code !== 'needs-secret') throw e; }
      finally { await fs.rm(scratch, { recursive: true, force: true }); }
    }
    assertCurrent(vault, owner);
    if (snap) return [content.refFile(title, snap.ref)];
  }
  if (kind === 'vault-template' && paths.length === 1 && nodes.get(paths[0]).kind === 'dir') {
    const prefix = paths[0] + '/', entries = [];
    for (const n of nodes.values()) if (n.kind !== 'dir' && n.path.startsWith(prefix)) {
      if (entries.length >= 500) throw new Error('A network template can contain at most 500 files');
      const bytes = await read(n.path);
      entries.push({ path: n.path.slice(prefix.length), size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), read: async () => bytes });
    }
    if (!entries.length) throw new Error('Choose a folder containing visible files');
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-network-drop-'));
    try {
      const file = path.join(scratch, 'template.integravault'), title = path.basename(paths[0]);
      await require('../packages/container').writePackage(file, { kind: 'vault', title, appVersion: 'network' }, entries, null);
      const bytes = await fs.readFile(file); if (bytes.length > MAX_SOURCE) throw new Error('This template package exceeds 5 MB');
      return [{ path: title + '.integravault', base64: bytes.toString('base64') }];
    } finally { await fs.rm(scratch, { recursive: true, force: true }); }
  }
  if (paths.some(p => nodes.get(p).kind === 'dir')) throw new Error('Drop a folder on Vault template, or choose individual files');
  const files = [];
  for (const rel of paths) files.push({ path: path.basename(rel), base64: (await read(rel)).toString('base64') });
  if (!require('../collab/network').validFiles(files)) throw new Error('Choose files with distinct portable names');
  return files;
}
module.exports = { snapshot };
