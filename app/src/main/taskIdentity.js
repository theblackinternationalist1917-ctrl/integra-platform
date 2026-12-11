'use strict';
// Private identity registry: a rename keeps the directory's device/inode identity. No task or
// permission data travels in a shared vault. Cross-device moves use an explicit relocation.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const appFiles = require('./appFiles');
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
class TaskIdentity {
  constructor(base) { this.base = base; this.keys = new Map(); this.queue = Promise.resolve(); }
  file(root) { return path.join(this.base, (this.keys.get(root) || hash(root)) + '.json'); }
  resolve(root, previous = null) {
    const run = this.queue.then(async () => {
      let stat;
      try { stat = await fs.stat(root); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
      const file = path.join(this.base, 'vault-identities.json');
      const data = await appFiles.readJson(file, () => ({ directories: {}, paths: {} }));
      const directory = `${stat.ino ? `${stat.dev}:${stat.ino}` : path.resolve(root)}:${stat.birthtimeMs}`;
      let key = data.directories[directory];
      if (previous) {
        // Relocation is allowed only after the old location is gone, so a copied vault cannot
        // silently acquire another open vault's private tasks.
        try { await fs.stat(previous); throw new Error('The previous vault still exists'); }
        catch (e) { if (e.code !== 'ENOENT') throw e; }
        key = data.paths[previous] || hash(previous);
      }
      if (!key) {
        // Adopt the existing path-keyed store once; replacing the folder later gets a fresh id.
        key = !data.paths[root] ? hash(root) : crypto.randomUUID();
      }
      data.directories[directory] = key; data.paths[root] = key;
      await appFiles.writeText(file, JSON.stringify(data));
      this.keys.set(root, key);
    });
    this.queue = run.catch(() => {}); return run;
  }
}
module.exports = { TaskIdentity };
