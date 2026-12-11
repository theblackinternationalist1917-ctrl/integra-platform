// One map of a network, shared by the Networks window and the in-app view: the same places, in
// the same order, under the same names. Everything here is plain data in, plain data out.
export const PAGES = [['home', 'Home', 'home'], ['shared', 'Shared', 'vault'], ['published', 'Published', 'work'], ['library', 'Library', 'packages'], ['commons', 'Commons', 'packages']];
export const TOOLS = [['goals', 'Goals'], ['curriculum', 'Curriculum'], ['atlas', 'Atlas'], ['news', 'Newsfeed'], ['community', 'Chatrooms']];
export const KIND = { work: 'Published note', core: 'Document', 'document-template': 'Document template', 'vault-template': 'Vault template', plan: 'Plan', curriculum: 'Curriculum', atlas: 'Atlas', feeds: 'Feed set', vault: 'Workspace' };
export const ICON = { work: 'work', core: 'core', 'document-template': 'templates', 'vault-template': 'vault', plan: 'goals', curriculum: 'curriculum', atlas: 'atlas', feeds: 'news', vault: 'vault' };
/** The library's shelves: everything a network keeps that is neither a note nor a workspace. */
export const SHELVES = [['Documents', ['core']], ['Templates', ['document-template', 'vault-template']], ['Packages', ['plan', 'curriculum', 'atlas', 'feeds']]];
export const pageLabel = id => id === 'overview' ? 'Overview' : PAGES.find(page => page[0] === id)?.[1] || '';
const newest = (a, b) => b.updatedAt - a.updatedAt;
const of = (state, test) => (state?.resources || []).filter(test).sort(newest);
export const published = state => of(state, r => r.kind === 'work');
export const shelved = state => of(state, r => r.kind !== 'work' && r.kind !== 'vault');
export const linked = state => of(state, r => r.kind === 'vault');

/** The workspace's notes, most recently edited first. Hidden folders and atlas folders are not notes. */
export function sharedNotes(tree) {
  const out = [];
  const walk = nodes => { for (const node of nodes || []) {
    if (node.name.startsWith('.')) continue;
    if (node.kind === 'dir') { if (!/\.atlas$/i.test(node.name)) walk(node.children); continue; }
    if (!/\.(md|markdown)$/i.test(node.name)) continue;
    const at = node.path.lastIndexOf('/');
    out.push({ path: node.path, name: node.name.replace(/\.(md|markdown)$/i, ''), folder: at < 0 ? '' : node.path.slice(0, at), mtimeMs: node.mtimeMs || 0 });
  } };
  walk(tree);
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
}

/** "now", "5 min", "3 h", "2 d", then the date: short enough to sit at the end of a row. */
export function ago(ms, now = Date.now()) {
  if (!ms) return '';
  const minutes = Math.floor((now - ms) / 60000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h`;
  if (minutes < 60 * 24 * 7) return `${Math.floor(minutes / (60 * 24))} d`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function counts(state, notes) {
  return { shared: notes.length, published: published(state).length, library: shelved(state).length, people: state?.peopleCount || state?.members?.length || 0 };
}

/** Everything in a network that matches the words typed: notes, published and library items, people, tools. */
export function find(state, notes, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const has = (...texts) => { const text = texts.join(' ').toLowerCase(); return words.every(word => text.includes(word)); };
  if (!words.length) return { notes: [], items: [], people: [], tools: [] };
  return {
    notes: notes.filter(n => has(n.name, n.folder)),
    items: of(state, r => has(r.title, r.body || '', KIND[r.kind] || '', ...(r.files || []).map(f => f.path))),
    people: (state?.members || []).filter(m => has(m.name)),
    tools: TOOLS.filter(([, label]) => has(label)),
  };
}
