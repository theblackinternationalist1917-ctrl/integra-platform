'use strict';
// Template snapshots include the whole visible folder tree, preserving binary files.
// Native pickers own source/destination authority; exports create new files only.
const fs = require('node:fs/promises');
const path = require('node:path');
const { validFiles, MAX_BYTES } = require('../collab/network');
const MAX_SOURCE = 5 * 1024 * 1024;
async function capture(source, directory = false) {
  const files = [];
  let total = 0;
  async function walk(abs, rel) {
    const stat = await fs.lstat(abs);
    if (stat.isSymbolicLink()) throw new Error('Templates cannot contain symbolic links');
    if (stat.isDirectory()) {
      for (const entry of await fs.readdir(abs)) {
        if (entry.startsWith('.') || ['node_modules', '__pycache__'].includes(entry)) continue;
        await walk(path.join(abs, entry), rel ? `${rel}/${entry}` : entry);
      }
    } else if (stat.isFile()) {
      total += stat.size;
      if (files.length >= 500 || total > MAX_SOURCE) throw new Error('An experimental network template can contain up to 500 files and 5 MB');
      const handle = await fs.open(abs, require('node:fs').constants.O_RDONLY | require('node:fs').constants.O_NOFOLLOW);
      let bytes;
      try { bytes = await handle.readFile(); } finally { await handle.close(); }
      if (bytes.length !== stat.size) throw new Error('A source file changed while the template was being captured; try again');
      files.push({ path: rel, base64: bytes.toString('base64') });
    } else throw new Error('Templates can contain ordinary files and folders only');
  }
  await walk(source, directory ? '' : path.basename(source));
  if (!files.length || !validFiles(files) || Buffer.byteLength(JSON.stringify(files)) > MAX_BYTES - 100000) throw new Error('The template is empty, too large, or contains a path that cannot be shared');
  return files;
}
async function exportFolder(destination, files, permission = () => {}) {
  if (!validFiles(files) || !files.length) throw new Error('This resource has no usable files');
  permission();
  await fs.mkdir(destination); // existing folders are never adopted or overwritten
  for (const file of files) {
    permission();
    const target = path.join(destination, ...file.path.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, Buffer.from(file.base64, 'base64'), { flag: 'wx' });
  }
  return destination;
}
async function makeHub(root) { await fs.mkdir(root, { recursive: true, mode: 0o700 }); return root; }
async function canonicalHubDir(root) { try { return await fs.realpath(root); } catch (e) { if (e.code === 'ENOENT') return root; throw e; } }
module.exports = { canonicalHubDir, makeHub, capture, exportFolder, MAX_SOURCE };
