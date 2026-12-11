'use strict';
/*
 * The plugin host (main process): finds plugins, keeps which are enabled, runs their main entries
 * with a narrow context, and routes a window's calls to the handlers they registered.
 *
 * Plugin folders: the app's own `plugins/` (shipped, can be switched off) and `<userData>/plugins/`
 * (installed by the person). A plugin id found in both is the installed one.
 */
const fs = require('node:fs');
const path = require('node:path');
const { parse, PERMISSIONS } = require('./manifest');

class PluginHost {
  constructor({ dirs, dataDir, stateFile, vault, platform = process.platform, notify = () => {}, log = () => {} }) {
    this.dirs = dirs; this.dataDir = dataDir; this.stateFile = stateFile; this.vault = vault; this.platform = platform;
    this.notify = notify; this.log = log;
    this.found = new Map(); this.running = new Map(); this.errors = new Map();
    this.enabled = this.#load();
  }

  #load() {
    try { const s = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); return { on: new Set(s.on || []), off: new Set(s.off || []) }; }
    catch { return { on: new Set(), off: new Set() }; }
  }
  #save() {
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    fs.writeFileSync(this.stateFile, JSON.stringify({ on: [...this.enabled.on], off: [...this.enabled.off] }), { mode: 0o600 });
  }

  /** Read every plugin folder. A broken one is listed with its error, never thrown. */
  scan() {
    this.found.clear(); this.errors.clear();
    for (const dir of this.dirs) {
      let names = [];
      try { names = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name); } catch { continue; }
      for (const name of names) {
        const root = path.join(dir, name);
        try {
          const manifest = parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8'), name);
          if (manifest.platforms && !manifest.platforms.includes(this.platform)) continue;
          this.found.set(manifest.id, { ...manifest, root, installed: dir === this.dirs[this.dirs.length - 1] });
        } catch (error) { this.errors.set(name, error.message); }
      }
    }
    return this;
  }

  isEnabled(id) { const p = this.found.get(id); return !!p && (this.enabled.on.has(id) || (p.defaultEnabled && !this.enabled.off.has(id))); }

  list() {
    return [...this.found.values()].map(p => ({ id: p.id, name: p.name, version: p.version, description: p.description, installed: p.installed,
      provides: p.provides, permissions: p.permissions.map(k => ({ key: k, text: PERMISSIONS[k] })), enabled: this.isEnabled(p.id), running: this.running.has(p.id),
      error: this.errors.get(p.id) || this.running.get(p.id)?.error || '' }))
      .concat([...this.errors].filter(([id]) => !this.found.has(id)).map(([id, error]) => ({ id, name: id, version: '', description: '', installed: false, permissions: [], enabled: false, running: false, error })));
  }

  /** The parts of the full app that enabled plugins bring in. */
  features() { return [...new Set([...this.found.values()].filter(p => this.isEnabled(p.id)).flatMap(p => p.provides))]; }

  /** What a window loads for the enabled plugins. */
  renderers() {
    return [...this.found.values()].filter(p => this.isEnabled(p.id) && (p.renderer || p.styles.length))
      .map(p => ({ id: p.id, renderer: p.renderer, styles: p.styles }));
  }

  async start() { for (const p of this.found.values()) if (this.isEnabled(p.id)) await this.#activate(p); }

  async #activate(p) {
    if (this.running.has(p.id)) return;
    const entry = { handlers: new Map(), disposers: [], module: null, error: '' };
    this.running.set(p.id, entry);
    if (!p.main) return;
    try {
      const mod = require(path.join(p.root, p.main));
      const has = k => p.permissions.includes(k);
      const dataDir = path.join(this.dataDir, p.id);
      const denied = k => () => { throw new Error(`${p.name} has not been given the "${k}" permission`); };
      const ctx = {
        id: p.id, root: p.root, platform: this.platform, log: (...a) => this.log(`[${p.id}]`, ...a),
        handle: (channel, fn) => { if (typeof fn !== 'function') throw new Error('handler must be a function'); entry.handlers.set(String(channel), fn); },
        emit: (event, payload) => this.notify(p.id, String(event), payload),
        onDispose: fn => entry.disposers.push(fn),
        dataDir: has('storage') ? (fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 }), dataDir) : null,
        vault: { read: has('vault.read') ? rel => this.vault().read(rel) : denied('vault.read'),
                 write: has('vault.write') ? (rel, text) => this.vault().write(rel, text) : denied('vault.write'),
                 create: has('vault.write') ? (rel, text) => this.vault().create(rel, text) : denied('vault.write') },
        permissions: p.permissions,
      };
      entry.module = mod;
      await mod.activate?.(ctx);
    } catch (error) { entry.error = error.message; this.log(`[${p.id}] failed to start:`, error.message); }
  }

  async #deactivate(id) {
    const e = this.running.get(id); if (!e) return;
    this.running.delete(id);
    for (const d of e.disposers.reverse()) { try { await d(); } catch { /* a plugin's cleanup must not stop another */ } }
    try { await e.module?.deactivate?.(); } catch { /* same */ }
  }

  async setEnabled(id, on) {
    const p = this.found.get(id); if (!p) throw new Error('No such plugin');
    if (on) { this.enabled.on.add(id); this.enabled.off.delete(id); await this.#activate(p); }
    else { this.enabled.on.delete(id); this.enabled.off.add(id); await this.#deactivate(id); }
    this.#save();
    return this.list().find(x => x.id === id);
  }

  async invoke(id, channel, args) {
    const e = this.running.get(id);
    const fn = e?.handlers.get(String(channel));
    if (!fn) throw new Error(`Plugin "${id}" has no "${channel}"`);
    return fn(...(Array.isArray(args) ? args : []));
  }

  /** A file inside an enabled plugin's folder, for the plugin protocol. Nothing outside the folder. */
  fileFor(id, rel) {
    const p = this.found.get(id);
    if (!p || !this.isEnabled(id)) return null;
    const abs = path.resolve(p.root, rel);
    if (!abs.startsWith(p.root + path.sep)) return null;
    try { const real = fs.realpathSync(abs); return real.startsWith(fs.realpathSync(p.root) + path.sep) ? real : null; } catch { return null; }
  }

  async stop() { for (const id of [...this.running.keys()]) await this.#deactivate(id); }
}
module.exports = { PluginHost };
