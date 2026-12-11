import { mountModule } from './host.js';
import { resolveEdition } from './edition.js';

export function createRegistry(store, authorize) {
  const active = new Map();
  const dependencies = new Map();
  return {
    enable(manifest) {
      const id = manifest.id;
      if (active.has(id)) throw new Error('Module already active: ' + id);
      const api = mountModule(manifest, store, (owner, action) =>
        active.get(id) === api && authorize(owner, action) === true);
      active.set(id, api);
      return api;
    },
    enableEdition(selected, packages) {
      const order = resolveEdition(selected, packages);
      const added = [];
      try {
        for (const id of order) {
          const entry = packages.get(id);
          if (entry.manifest?.id !== id) throw new Error('Package identity mismatch: ' + id);
          const required = [...new Set(entry.requires ?? [])];
          if (active.has(id)) {
            const current = dependencies.get(id) ?? [];
            if (current.length !== required.length || current.some(key => !required.includes(key))) {
              throw new Error('Active module has different dependencies: ' + id);
            }
            continue;
          }
          this.enable(entry.manifest);
          added.push(id);
          dependencies.set(id, required);
        }
      } catch (error) {
        for (const id of added.reverse()) this.disable(id);
        throw error;
      }
      return order;
    },
    disable(id) {
      for (const [dependent, required] of dependencies) {
        if (required.includes(id)) throw new Error(dependent + ' requires ' + id);
      }
      dependencies.delete(id);
      return active.delete(id);
    },
    get(id) { return active.get(id) ?? null; }
  };
}
