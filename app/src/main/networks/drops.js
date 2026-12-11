'use strict';
const { capture, assertCurrent } = require('../vaultBoundary');
const KINDS = new Set(['core', 'work', 'document-template', 'vault-template', 'plan', 'curriculum', 'atlas', 'feeds']);
const EXTENSIONS = { core: /\.(md|markdown|txt)$/i, 'vault-template': /\.(integravault|integraref)$/i, plan: /\.(integraboard|integraplan)$/i, curriculum: /\.integracourse$/i, atlas: /\.integraatlas$/i, feeds: /\.(md|opml|xml)$/i };
class NetworkDrops {
  constructor({ now = Date.now } = {}) { this.now = now; this.sources = new Map(); }
  register(vault, input) {
    if (!input || !/^[0-9a-f-]{36}$/.test(input.token) || !Array.isArray(input.paths) || !input.paths.length || input.paths.length > 500) throw new Error('Drag files from Integra’s file tree or explorer');
    const paths = [...new Set(input.paths.map(p => vault.checkPath(p)))];
    const owner = capture(vault);
    while (this.sources.size >= 16) this.sources.delete(this.sources.keys().next().value);
    this.sources.set(input.token, { owner, paths, at: this.now() }); return { registered: true };
  }
  async prepare(vault, token, kind, flush, shared = null) {
    const source = this.sources.get(token);
    if (!source || this.now() - source.at > 120000) throw new Error('Drag the file again from Integra’s file tree or explorer');
    if (!KINDS.has(kind)) throw new Error('Choose a network publishing option');
    assertCurrent(vault, source.owner); await flush(); assertCurrent(vault, source.owner);
    const files = await require('./dropFiles').snapshot(vault, source.owner, source.paths, kind, shared);
    assertCurrent(vault, source.owner);
    if (kind !== 'work' && files.length !== 1) throw new Error('Drop one document or package for this option');
    if (EXTENSIONS[kind] && !EXTENSIONS[kind].test(files[0].path)) throw new Error('This file does not match the selected network option');
    const name = files.map(f => f.path.replace(/\.integraref$/i, '')).join(', '), title = files[0].path.replace(/\.[^.]+$/, '');
    if (kind === 'core') {
      const body = Buffer.from(files[0].base64, 'base64').toString('utf8');
      if (body.length > 100000) throw new Error('Core documents are limited to 100,000 characters');
      return { name, title, body };
    }
    return { name, title, files };
  }
}
module.exports = { NetworkDrops };
