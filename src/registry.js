import { mountModule } from './host.js';

export function createRegistry(store, authorize) {
  const active = new Map();
  return {
    enable(manifest) {
      const id = manifest.id;
      if (active.has(id)) throw new Error('Module already active: ' + id);
      const api = mountModule(manifest, store, (owner, action) =>
        active.get(id) === api && authorize(owner, action) === true);
      active.set(id, api);
      return api;
    },
    disable(id) { return active.delete(id); },
    get(id) { return active.get(id) ?? null; }
  };
}
