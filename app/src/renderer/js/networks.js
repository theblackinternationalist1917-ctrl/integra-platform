// The Networks window's controller: which network, which page, and the sidebar that says so.
// What a page contains is networkPages.js, shared with the in-app view.
import { networkIcon } from './networkIcons.js';
import { el, button } from './networkElements.js';
import { networkForms } from './networkForms.js';
import { networkPages } from './networkPages.js';
import { networkParent, networkEntry } from './networkCatalog.js';
import { PAGES, pageLabel, sharedNotes, counts } from './networkPlaces.js';
import { plainError } from './dom.js';
export function networksView({ root, api, openFeature, onSection = () => {}, onNetworkChange = () => {} }) {
const $ = id => root.querySelector(`[data-net="${id}"]`);
const content = $('content'), tabs = $('tabs'), search = $('search');
let networks = [], alias = '', active = null, state = null, notes = [], page = 'home', selected = null, sequence = 0, timer;
const notify = text => { $('status').textContent = plainError(text); };
const safe = fn => async () => { try { await fn(); } catch (e) { notify(e.message); } };
async function reload() {
  const ticket = ++sequence, id = active;
  const result = await api.list();
  if (ticket !== sequence) return;
  networks = result.networks; alias = result.alias;
  if (id && !networkParent(networks, id)) { active = null; state = null; notes = []; onSection(); draw(); return; }
  if (!id) { state = null; notes = []; draw(); return; }
  try {
    const next = await api.state(id);
    // The shared workspace's own notes: listed here, opened in the main window.
    const tree = next.profile && !next.collection ? await api.feature(id, 'vault:tree', []).catch(() => []) : [];
    if (ticket !== sequence || id !== active) return;
    state = next; notes = sharedNotes(tree); draw();
  } catch (error) {
    if (ticket !== sequence || id !== active) return;
    state = null; notes = []; draw(); notify(error.message);
  }
}
async function select(id) { onSection(); active = id; state = null; notes = []; page = 'home'; selected = null; search.value = ''; notify(''); draw(); await reload(); }
function go(next) { onSection(); page = next; selected = null; search.value = ''; draw(); }
const forms = networkForms({ api, editorHost: content, current: () => state, networks: () => networks, reload, select, alias: () => alias, notify });
const view = { networks: () => networks, state: () => state, notes: () => notes, id: () => active, name: () => networkEntry(networks, active)?.name, paused: () => networkEntry(networks, active)?.paused,
  go, open: id => { selected = id; draw(); }, back: () => { selected = null; draw(); }, select, reload,
  // The sidebar already lists the tools, so Home does not repeat them.
  tools: null, openTool: tool => openFeature(active, tool, state.profile.name), drop: { api, current: () => state, forms, notify } };
const pages = networkPages({ host: content, api, forms, notify, view });
function draw() {
  tabs.replaceChildren(); root.classList.toggle('is-network-picker', !active);
  onNetworkChange(state?.profile?.name || networkEntry(networks, active)?.name || null);
  const ready = !!state?.profile && !state.collection, query = search.value.trim();
  const item = ready && selected && state.resources.find(r => r.id === selected);
  tabs.hidden = !ready; search.parentElement.hidden = !ready; $('foot').hidden = true;
  const member = !!active && !state?.collection; $('leave').hidden = !member; $('leave').textContent = state?.parentId ? 'Leave workspace' : 'Leave network';
  $('invite').hidden = !ready || !!state.blocked; $('settings').hidden = !ready || !state.canManage;
  // Where you are, as a path: the network, then the page, then the thing open on it.
  const place = !ready ? [] : item ? [pageLabel(item.kind === 'work' ? 'published' : item.kind === 'vault' ? 'shared' : 'library'), item.title] : query ? ['Search'] : page === 'home' ? [] : [pageLabel(page)];
  $('breadcrumb').textContent = [state?.parentName, state?.profile?.name || networkEntry(networks, active)?.name || 'Networks', ...place].filter(Boolean).join(' / ');
  if (ready) {
    const count = counts(state, notes);
    for (const [id, label, icon] of PAGES) {
      const b = button('', () => go(id)); b.append(networkIcon(icon), el('span', null, label));
      if (count[id] != null) b.append(el('span', 'net-nav-count', count[id]));
      const here = page === id && !query; b.classList.toggle('is-active', here); b.setAttribute('aria-current', here ? 'page' : 'false'); tabs.append(b);
    }
  }
  pages.draw({ page, selected, query, networks: networks.length });
}
$('choose-network').addEventListener('click', safe(() => select(null)));
$('create').addEventListener('click', forms.create);
$('join').addEventListener('click', forms.join);
$('leave').addEventListener('click', safe(async () => { const id = active, result = await api.leave(id); if (result?.left && active === id) { notify(''); await select(null); } }));
$('refresh').addEventListener('click', safe(reload));
$('settings').addEventListener('click', () => forms.settings());
$('invite').addEventListener('click', safe(async () => { await api.invite(active); notify('Invite copied'); }));
search.addEventListener('input', () => { onSection(); selected = null; draw(); });
search.addEventListener('keydown', event => { if (event.key === 'Escape' && search.value) { event.stopPropagation(); search.value = ''; draw(); } });
api.onChanged(() => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (document.querySelector('dialog[open]')) { notify('Updates available'); return; }
    reload().catch(e => notify(e.message));
  }, 200);
});
reload().catch(e => notify(e.message));

return { reload, select, current: () => active, name: () => state?.profile?.name || networkEntry(networks, active)?.name || 'Network', destroy() { clearTimeout(timer); pages.destroy(); } };
}
