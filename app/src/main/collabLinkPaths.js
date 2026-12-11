'use strict';
// Migration aliases remain scoped to the captured editor vault.
module.exports = function({vault,current}) { return {
    async backlinks(index, rel) {
      const root = vault.root, generation = vault.generation, cur = await current();
      const resolve = cur && require('./collab/linkAliases').noteResolver(cur.shared.docs);
      const result = await index.backlinks(rel, resolve || undefined);
      if (vault.root !== root || vault.generation !== generation) throw new Error('Vault changed; refresh its links');
      return result;
    },
    async resolveMediaPath(rel, context) {
      const root = vault.root, generation = vault.generation, cur = await current();
      if (vault.root !== root || vault.generation !== generation) throw new Error('Vault changed; refresh its files');
      return cur ? require('./collab/linkAliases').resolveAlias(rel, cur.shared.docs, context) : rel;
    },
    async tree() {
      const root = vault.root, generation = vault.generation;
      const cur = await current(), nodes = await vault.tree();
      if (vault.root !== root || vault.generation !== generation) throw new Error('Vault changed; refresh its files');
      return cur ? require('./collab/linkAliases').annotateTree(nodes, cur.shared.docs) : nodes;
    },
}; };
