/**
 * Resolve a selection against installed package metadata before activating it.
 * Optional capabilities remain discoverable at runtime and add no dependencies.
 */
export function resolveEdition(selected, packages) {
  const order = new Set();
  const visiting = new Set();

  function visit(id, requiredBy) {
    if (order.has(id)) return;
    if (visiting.has(id)) throw new Error('Circular module dependency: ' + [...visiting, id].join(' → '));
    const entry = packages.get(id);
    if (!entry) throw new Error('Missing module: ' + id + (requiredBy ? ' (required by ' + requiredBy + ')' : ''));
    visiting.add(id);
    for (const dependency of entry.requires ?? []) visit(dependency, id);
    visiting.delete(id);
    order.add(id);
  }

  for (const id of selected) visit(id);
  return [...order];
}
