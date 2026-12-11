// One network row for a collection, with workspace destinations nested underneath it.
export const networkParent = (networks, id) => networks.find(n => n.id === id || n.workspaces?.some(w => w.id === id));
export const networkEntry = (networks, id) => networks.find(n => n.id === id) || networks.flatMap(n => n.workspaces || []).find(w => w.id === id);
export const networkDestinations = networks => networks.flatMap(n => n.collection ? n.workspaces.map(w => ({ ...w, name: `${n.name} / ${w.name}` })) : [n]);
export function networkOptions(networks, el) {
  const option = entry => { const node = el('option', null, entry.name); node.value = entry.id; return node; };
  return networks.flatMap(n => {
    if (!n.collection) return [option(n)];
    const group = el('optgroup'); group.label = `${n.name} · workspaces`; group.append(...n.workspaces.map(option));
    return [option(n), group];
  });
}
