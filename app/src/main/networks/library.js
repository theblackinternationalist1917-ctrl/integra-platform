'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const { capture, assertCurrent } = require('../vaultBoundary');
const { unpack, describe, cleanTitle } = require('./libraryFiles');
const content = require('./content');
const PREVIEW_MAX = 25 * 1024 * 1024; // one file opened in a preview (the PDF reader's own limit); larger ones are listed, and added whole
// What a template opens on: its shallowest note, a read-me or index before others.
const opening = files => files.filter(f => /\.(md|markdown)$/i.test(f.path)).sort((a, b) => a.path.split('/').length - b.path.split('/').length
  || !/^(read ?me|index|start|welcome|overview)\b/i.test(path.posix.basename(a.path)) - !/^(read ?me|index|start|welcome|overview)\b/i.test(path.posix.basename(b.path)) || a.path.localeCompare(b.path))[0];
const listed = file => ({ path: file.path, bytes: file.size, type: 'pending' });

class NetworkLibrary {
  constructor({ networks, getVault, storage = vault => vault, trash }) { Object.assign(this, { networks, getVault, storage, trash }); this.previews = new Map(); }
  async preview(id, resource, input = {}) {
    if (input.passphrase != null && (typeof input.passphrase !== 'string' || input.passphrase.length > 1024)) throw new Error('Enter a valid passphrase');
    const item = await this.networks.resource(id, resource), vault = this.getVault();
    const owner = vault.isOpen ? capture(vault) : null;
    const localVault = owner ? path.basename(owner.root) : null;
    const ref = content.parseRef(item);
    let files, previews;
    if (ref) {
      // A template on demand: its file list now, a file's bytes when it is opened (previewFile) or added.
      const shared = await this.networks.current(id);
      files = await content.manifest(shared, ref);
      previews = files.map(listed);
      if (input.thumbnail === true) {
        const first = opening(files.filter(f => f.size <= 256 * 1024));
        if (first) previews = [await describe({ path: first.path, data: await content.fileBytes(shared, first) })];
      }
    } else {
      try { files = await unpack(item, input.passphrase); }
      catch (e) { if (e.code === 'needs-secret') return { title: item.title, locked: true, files: [], localVault }; throw e; }
      previews = await Promise.all(files.map(describe));
    }
    if (owner) assertCurrent(vault, owner);
    const current = await this.networks.resource(id, resource);
    if (current.revision !== item.revision) throw new Error('Submission changed. Open its preview again.');
    let token = null;
    if (owner && files.length && input.thumbnail !== true) {
      token = crypto.randomUUID();
      while (this.previews.size >= 4) this.previews.delete(this.previews.keys().next().value);
      this.previews.set(token, { id, resource, revision: item.revision, title: item.title, files, ref, owner, at: Date.now() });
    }
    return { title: item.title, kind: item.kind, revision: item.revision, body: item.kind === 'core' ? '' : item.body, files: previews, localVault, token,
      ...(ref ? { template: { files: ref.files, bytes: ref.bytes } } : {}) };
  }
  /** One file of a template on demand, fetched from a member if this device does not hold it yet. */
  async previewFile(id, resource, input = {}) {
    const item = await this.networks.resource(id, resource), ref = content.parseRef(item);
    if (!ref || typeof input.path !== 'string' || input.revision !== item.revision) throw new Error('Submission changed. Open its preview again.');
    const shared = await this.networks.current(id), entry = (await content.manifest(shared, ref)).find(f => f.path === input.path);
    if (!entry) throw new Error('That file is not in this template');
    if (entry.size > PREVIEW_MAX) return { path: entry.path, bytes: entry.size, type: 'file' };
    return describe({ path: entry.path, data: await content.fileBytes(shared, entry, PREVIEW_MAX) });
  }
  async add(token, { progress } = {}) {
    const preview = this.previews.get(token);
    if (!preview || Date.now() - preview.at > 10 * 60 * 1000) throw new Error('Open the preview again before adding it');
    this.previews.delete(token);
    const vault = this.getVault(), check = () => assertCurrent(vault, preview.owner);
    check();
    const current = await this.networks.resource(preview.id, preview.resource); check();
    if (current.revision !== preview.revision) throw new Error('Submission changed. Open its preview again.');
    const shared = preview.ref ? await this.networks.current(preview.id) : null;
    if (shared) {
      // Everything is fetched before the first file is written, so a member going offline leaves no half-added template.
      let done = 0;
      for (const file of preview.files) { await content.ensure(shared, file.sha256, file.size); progress?.(++done, preview.files.length); }
      check();
    }
    const store = this.storage(vault);
    const folder = `Network imports/${cleanTitle(preview.title)}-${crypto.randomBytes(3).toString('hex')}`;
    const written = [];
    try {
      for (const file of preview.files) {
        const target = `${folder}/${file.path}`, dir = path.posix.dirname(target);
        check(); vault.assertWritable?.(target, { create: true });
        await store.mkdirp(dir); check();
        vault.assertWritable?.(target, { create: true });
        if (shared) await store.createFrom(target, content.storeFor(shared).file(file.sha256));
        else await store.createBytes(target, file.data);
        written.push(target); check();
      }
    } catch (e) {
      for (const file of written.reverse()) { try { check(); await store.trash(file, this.trash); } catch {} }
      throw e;
    }
    if (shared) content.tidy(shared).catch(() => {}); // keeps fetched copies within the cache budget
    return { folder, files: written.length, vault: path.basename(preview.owner.root) };
  }
}
module.exports = { NetworkLibrary };
