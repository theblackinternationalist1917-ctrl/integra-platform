'use strict';
const { pathKey } = require('./paths');
/** Exact filesystem names stay distinct. A folded lookup is usable only when it
 * identifies one physical file, never an arbitrary member of a collision. */
class DiskFiles extends Map {
  constructor() { super(); this.folded = new Map(); this.directories = new Set(); this.directoryPaths = new Set(); this.emptyFolders = new Set(); }
  candidates(name) { return [...(this.folded.get(pathKey(name)) || [])].map(key => super.get(key)); }
  exact(name) { return super.get(name); }
  get(name) { return super.get(name) || (this.candidates(name).length === 1 ? this.candidates(name)[0] : undefined); }
  has(name) { return Boolean(this.get(name)); }
  set(name, file) {
    const key = file.path, folded = pathKey(key);
    if (!this.folded.has(folded)) this.folded.set(folded, new Set());
    this.folded.get(folded).add(key); return super.set(key, file);
  }
  delete(name) {
    const file = this.get(name); if (!file) return false;
    const group = this.folded.get(pathKey(file.path)); group?.delete(file.path);
    if (!group?.size) this.folded.delete(pathKey(file.path));
    return super.delete(file.path);
  }
}
module.exports = { DiskFiles };
