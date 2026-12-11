// The pages of a network, drawn the same way in the Networks window and the in-app view.
// A controller (networks.js, networkCompact.js) owns which network and page are showing; this
// file owns what each page contains, so the two surfaces cannot drift apart.
import { networkPicker } from './networkPicker.js';
import { el, button } from './networkElements.js';
import { overviewCover, overviewPage } from './networkOverview.js';
import { galleryPreviews } from './networkGallery.js';
import { networkIcon } from './networkIcons.js';
import { networkPreview } from './networkPreview.js';
import { bindNetworkDrop } from './networkDrops.js';
import { renderCommonsPage } from './networkCommons.js';
import { KIND, ICON, SHELVES, TOOLS, pageLabel, published, shelved, linked, ago, find } from './networkPlaces.js';

/** The first words of a note, without its markdown marks. */
const excerpt = text => String(text || '').replace(/^\s*#+\s.*$/gm, '').replace(/^\s*[-*+]\s+(\[.\]\s+)?/gm, '').replace(/[#*_`>\[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 150);

export function networkPages({ host, api, forms, notify, view }) {
  let preview = null, shown = '', read = '', gallery = null;
  const safe = fn => async () => { try { await fn(); } catch (e) { notify(e.message); } };
  const state = () => view.state(), id = () => view.id();
  const canPublish = () => !state().blocked, canEdit = () => state().canEdit && !state().blocked;
  const openWorkspace = safe(() => api.openWorkspace(id()));

  function title(text, about, ...actions) {
    const head = el('header', 'net-page-head'), copy = el('div');
    copy.append(el('h1', 'net-page-title', text)); if (about) copy.append(el('p', 'net-about', about));
    head.append(copy);
    const shown = actions.filter(Boolean);
    if (shown.length) { const side = el('div', 'net-actions'); side.append(...shown); head.append(side); }
    host.append(head);
  }
  function row(icon, name, detail, meta, run) {
    const b = button('', run, 'net-row'), copy = el('span', 'net-row-copy');
    copy.append(el('strong', null, name)); if (detail) copy.append(el('small', null, detail));
    b.append(networkIcon(icon), copy); if (meta) b.append(el('span', 'net-row-meta', meta));
    return b;
  }
  /** A note or library item as a card: what it is, its name, how it begins, who and when. */
  function card(icon, kind, name, excerpt, meta, run, item = null) {
    const b = button('', run, 'net-card'), top = el('span', 'net-card-top');
    if (item) b.append(gallery.cover(item, icon));
    top.append(networkIcon(icon), el('span', null, kind)); b.append(top, el('strong', null, name));
    if (excerpt) b.append(el('span', 'net-card-excerpt', excerpt));
    b.append(el('span', 'net-card-meta', meta)); return b;
  }
  const noteRow = note => card('core', note.folder || 'Shared note', note.name, '', ago(note.mtimeMs), safe(() => api.openWorkspace(id(), note.path)));
  const author = item => state().members.find(m => m.device === item.updatedBy)?.name || '';
  const itemRow = item => card(ICON[item.kind] || 'work', KIND[item.kind] || 'File', item.title, excerpt(item.preview || item.body), [author(item), ago(item.updatedAt)].filter(Boolean).join(' · '), () => view.open(item.id), item);
  function panel(name, rows, { actions = [], more = null, empty = '' } = {}) {
    const box = el('section', 'net-panel'), head = el('header', 'net-panel-head');
    head.append(el('h2', null, name), el('span', 'net-count', String(rows.length)), ...actions.filter(Boolean));
    box.append(head);
    if (rows.length) { const list = el('div', rows[0].classList.contains('net-card') ? 'net-cards' : 'net-rows'); list.append(...rows.slice(0, more ? more.limit : rows.length)); box.append(list); }
    else box.append(el('p', 'net-none', empty));
    if (more && rows.length > more.limit) box.append(button(`All ${rows.length} ${more.label}`, () => view.go(more.page), 'net-more'));
    return box;
  }
  /** One control to add a kind of thing: click to choose a file, or drop one on it. */
  function add(kind, label) {
    const b = button('', () => forms.resource(kind), 'net-add net-drop-target'); b.append(networkIcon('plus'), el('span', null, label));
    b.title = kind === 'core' ? 'Write a document, or drop a note here' : 'Choose a file, or drop one here';
    return bindNetworkDrop(b, kind, view.drop);
  }

  function home() {
    const s = state(), notes = view.notes(), people = s.peopleCount || s.members.length;
    host.append(overviewCover({ state: s, api, open: () => view.go('overview'), reload: view.reload, notify }));
    host.append(panel('Core documents', s.resources.filter(r => r.kind === 'core').map(itemRow), { actions: [canPublish() && add('core', 'New document')], empty: 'No core documents yet' }));
    const meta = el('p', 'net-meta');
    const parentNet = s.profile?.parentGlobalId ? (view.networks?.() || []).find(n => n.id === s.profile.parentGlobalId) : null;
    meta.append(
      ...(parentNet ? [button(`↑ Subnet of ${parentNet.name}`, () => view.select(parentNet.id), 'net-ghost')] : []),
      el('span', null, `${people} ${people === 1 ? 'member' : 'members'}`),
      el('span', null, s.peers ? 'Connected' : 'Working locally'),
      el('span', null, s.canManage ? 'Administrator' : s.canEdit ? 'Contributor' : 'Member'),
    );
    host.append(meta);
    if (api.create) {
      const allNets = view.networks?.() || [];
      const byId = new Map(allNets.map(n => [n.id, n]));
      const ancestors = new Set([id()]);
      let cur = byId.get(id());
      while (cur?.parentGlobalId && !ancestors.has(cur.parentGlobalId)) { ancestors.add(cur.parentGlobalId); cur = byId.get(cur.parentGlobalId); }
      const subnets = allNets.filter(n => n.parentGlobalId === id());
      const otherCandidates = allNets.filter(n => !n.collection && !ancestors.has(n.id) && n.parentGlobalId !== id());
      const subRows = subnets.map(sub => row('vault', sub.name, sub.about || 'Subnet', sub.peers ? 'Connected' : 'Working locally', () => view.select(sub.id)));
      host.append(panel('Subnets', subRows, {
        actions: [
          otherCandidates.length && api.configure && button('Fuse existing…', () => forms.fuseInto(id()), 'net-ghost'),
          button('New subnet', () => forms.create({ parentGlobalId: id() }), 'net-ghost'),
        ],
        empty: 'No subnets yet — create one or fuse any existing network here',
      }));
    }
    if (s.blocked) host.append(el('p', 'net-warning', s.blocked));
    if (view.tools) {
      const tools = el('nav', 'net-tools'); tools.setAttribute('aria-label', 'Network tools');
      for (const [tool, label] of TOOLS.filter(([tool]) => view.tools.includes(tool))) { const b = button('', safe(() => view.openTool(tool)), 'net-tool'); b.append(networkIcon(tool), el('span', null, label)); tools.append(b); }
      host.append(tools);
    }
    // Side by side: what is being written together now, and what has been handed over as finished.
    const pair = el('div', 'net-pair');
    pair.append(
      panel('Shared', notes.map(noteRow), { actions: [button('Open workspace', openWorkspace, 'net-ghost')], more: { limit: 6, page: 'shared', label: 'shared items' }, empty: 'Nothing shared yet' }),
      panel('Published', published(s).map(itemRow), { actions: [canPublish() && add('work', 'Publish')], more: { limit: 6, page: 'published', label: 'published items' }, empty: 'Nothing published yet' }));
    host.append(pair, panel('Library', shelved(s).filter(r => r.kind !== 'core').map(itemRow), { more: { limit: 4, page: 'library', label: 'library items' }, empty: 'The library is empty' }));
  }
  function shared() {
    title('Shared', '', button('Open workspace', openWorkspace, 'net-primary'));
    host.append(panel('Notes', view.notes().map(noteRow), { empty: 'Nothing shared yet' }));
    const link = canEdit() && api.linkVault && button('Link a workspace…', safe(async () => { await api.linkVault(id()); await view.reload(); }), 'net-ghost');
    const links = linked(state());
    if (links.length || link) host.append(panel('Linked workspaces', links.map(itemRow), { actions: [link], empty: 'No linked workspaces' }));
  }
  function publishedPage() {
    title('Published', '', view.publishCurrent && canPublish() && button('Publish current note…', safe(() => view.publishCurrent()), 'net-primary'));
    host.append(panel('Notes', published(state()).map(itemRow), { actions: [canPublish() && add('work', 'Publish')], empty: 'Nothing published yet' }));
  }
  function library() {
    title('Library');
    for (const [name, kinds] of SHELVES) {
      const adds = canPublish() ? kinds.map(kind => add(kind, KIND[kind])) : [];
      host.append(panel(name, shelved(state()).filter(r => kinds.includes(r.kind)).map(itemRow), { actions: adds, empty: `No ${name.toLowerCase()} yet` }));
    }
  }
  function people() {
    const s = state();
    title('People', '', s.canManage && api.configure && button('Choose contributors', () => forms.settings(), 'net-ghost'));
    const box = el('section', 'net-panel'), list = el('div', 'net-rows');
    for (const m of s.members) {
      const line = el('div', 'net-row net-person'), copy = el('span', 'net-row-copy');
      copy.append(el('strong', null, m.name + (m.you ? ' · You' : '')), el('small', null, m.device.slice(0, 12)));
      line.append(el('span', 'net-avatar', m.name.slice(0, 1).toUpperCase()), copy, el('span', 'net-row-meta', m.creator ? 'Creator' : m.admin ? 'Administrator' : m.contributor ? 'Contributor' : 'Member'));
      if (s.creator && !m.creator && api.admin) line.append(button(m.admin ? 'Remove admin role' : 'Make administrator', safe(async () => { await api.admin(id(), m.device, !m.admin); await view.reload(); }), 'net-ghost'));
      list.append(line);
    }
    box.append(list); host.append(box);
  }
  function results(query) {
    const hit = find(state(), view.notes(), query), total = hit.notes.length + hit.items.length + hit.people.length + hit.tools.length;
    title(`Results for “${query}”`);
    if (!total) { host.append(el('p', 'net-none net-none-page', 'Nothing in this network matches')); return; }
    if (hit.tools.length && view.openTool) host.append(panel('Tools', hit.tools.map(([tool, label]) => row(tool, label, '', '', safe(() => view.openTool(tool))))));
    if (hit.notes.length) host.append(panel('Shared', hit.notes.map(noteRow)));
    const pub = hit.items.filter(r => r.kind === 'work'), rest = hit.items.filter(r => r.kind !== 'work');
    if (pub.length) host.append(panel('Published', pub.map(itemRow)));
    if (rest.length) host.append(panel('Library', rest.map(itemRow)));
    if (hit.people.length) host.append(panel('People', hit.people.map(m => row('members', m.name, '', m.creator ? 'Creator' : m.admin ? 'Administrator' : 'Member', () => view.go('people')))));
  }
  function item(resource, from) {
    const s = state(), manage = [];
    if ((s.canEdit || resource.kind !== 'vault' && (resource.createdBy || resource.updatedBy) === s.device) && !s.blocked && api.remove) manage.push({ label: 'Edit', run: () => forms.resource(resource.kind, resource) }, { label: 'Remove', run: () => forms.remove(resource) });
    if (resource.kind === 'vault' && api.joinVault) manage.push({ label: 'Open network', run: safe(async () => { const result = await api.joinVault(id(), resource.id); if (result) await view.select(result.id); }) });
    preview = networkPreview({ host, api, network: id(), item: resource, back: () => view.back(), backLabel: pageLabel(from) || 'Back', notify, manage });
  }
  /** A legacy collection is only a list of the workspaces inside it. */
  function collection() {
    const s = state();
    title(s.profile.name, s.profile.about);
    host.append(panel('Workspaces', s.workspaces.map(w => row('vault', w.name, w.paused || (w.cacheReady ? 'Available offline' : 'Waiting for first sync'), '', safe(() => view.select(w.id))))));
  }
  /** No network chosen, or none joined: the two ways in, plus solo Public Commons. */
  function start(none) {
    host.append(networkPicker({
      networks: view.networks?.() || [],
      none,
      select: view.select,
      create: api.create && forms.create,
      join: forms.join,
      openCommons: window.integra?.kernel?.commons ? () => view.go('commons') : null,
    }));
  }
  function commonsPage() {
    preview = renderCommonsPage({
      host,
      kernelApi: window.integra?.kernel,
      targetScopeId: id() || 'solo-local',
      targetName: state()?.profile?.name || 'Solo workspace',
      back: !id() ? () => view.go('home') : null,
      notify,
    });
  }
  function waiting(name, paused) {
    title(name || 'Network', paused || 'Syncing…', api.reconnect && button('Reconnect', safe(async () => { await api.reconnect(id()); await view.reload(); }), 'net-ghost'));
  }

  const PAGE = { home, overview: () => overviewPage(host, state(), forms.overview, () => view.go('home')), shared, published: publishedPage, library, commons: commonsPage, people };
  function draw({ page = 'home', selected = null, query = '', networks = 0 } = {}) {
    if (host.querySelector('.net-editor-workspace')) return;
    const s = state(), open = selected && s?.profile && !s.collection && s.resources.find(r => r.id === selected);
    // A background refresh while something is being read leaves the reader as it is.
    const reading = open ? `${id()}|${open.id}|${open.revision}` : '';
    if (reading && reading === read && preview) return;
    read = reading; gallery?.destroy(); gallery = galleryPreviews(api, id()); preview?.destroy(); preview = null; host.replaceChildren();
    const key = `${id()}|${page}|${selected}|${query}`; if (key !== shown) { shown = key; host.scrollTop = 0; }
    if (!id() && page === 'commons') return commonsPage();
    if (!id()) return start(!networks);
    if (!s?.profile) return waiting(view.name(), view.paused());
    if (s.collection) return collection();
    if (open) return item(open, page);
    if (query.trim()) return results(query.trim());
    (PAGE[page] || home)();
  }
  return { draw, destroy() { gallery?.destroy(); preview?.destroy(); preview = null; read = ''; } };
}
