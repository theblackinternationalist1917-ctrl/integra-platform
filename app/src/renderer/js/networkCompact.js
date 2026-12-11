// The in-app Networks view (Shift+I or Star → Networks): a full, first-class centre view
// alongside Plans, Curriculum, Atlas, News, and Web browser — no separate window needed.
import { el, button } from './networkElements.js';
import { networkForms } from './networkForms.js';
import { networkPages } from './networkPages.js';
import { networkFeatures } from './networkFeatures.js';
import { centreViews } from './centreViews.js';
import { networkIcon } from './networkIcons.js';
import { networkParent, networkEntry } from './networkCatalog.js';
import { PAGES, TOOLS, sharedNotes } from './networkPlaces.js';
import { motion } from './goalsKit.js';
export function networkCompact({ api, publish, notify, onVisibility = () => {}, beforeShow = () => {} }) {
  const pane = el('section', 'network-compact'); pane.id = 'network-compact'; pane.hidden = true; pane.setAttribute('aria-label', 'Networks');
  const head = el('header', 'network-compact-head'), name = el('strong', null, 'Networks');
  const choose = button('‹ All networks', () => select(null), 'network-picker-back');
  const finder = el('label', 'net-search'), search = el('input'); search.type = 'search'; search.placeholder = 'Find in this network'; search.setAttribute('aria-label', search.placeholder);
  finder.append(networkIcon('search'), search);
  const close = button('', hide); close.title = 'Close'; close.setAttribute('aria-label', 'Close Networks view'); close.append(networkIcon('close'));
  head.append(choose, name, finder, close);
  const tabs = el('nav', 'network-compact-tabs'); tabs.setAttribute('aria-label', 'Network pages');
  const content = el('div', 'network-compact-body net-pages'), status = el('p', 'network-compact-status'); status.setAttribute('role', 'status');
  const foot = el('footer', 'network-compact-foot'), membership = el('div', 'network-compact-membership'), manage = el('div', 'network-compact-manage');
  foot.append(membership, manage);
  const toolStage = el('div', 'network-compact-tool'); toolStage.hidden = true;
  pane.append(head, tabs, status, content, foot, toolStage); document.querySelector('.center').append(pane);
  let networks = [], alias = '', selected = null, state = null, notes = [], page = 'home', item = null, loading = 0, returnFocus = null, activeTool = null;
  const say = text => { status.textContent = text || ''; };
  const safe = fn => async () => { try { await fn(); } catch (e) { say(e.message); } };
  async function closeTool() {
    if (!activeTool) return;
    const prev = activeTool; activeTool = null;
    toolStage.hidden = true; toolStage.replaceChildren();
    await prev.close().catch(() => {});
  }
  async function reload() {
    const seq = ++loading, result = await api.list(); if (seq !== loading) return;
    networks = result.networks; alias = result.alias;
    if (selected && !networkParent(networks, selected)) { await closeTool(); selected = null; }
    let next = null, tree = [];
    if (selected) {
      next = await api.state(selected);
      if (next.profile && !next.collection) tree = await api.feature(selected, 'vault:tree', []).catch(() => []);
      if (seq !== loading) return;
    }
    state = next; notes = sharedNotes(tree); draw();
  }
  async function select(id) { await closeTool(); selected = id; state = null; notes = []; page = 'home'; item = null; search.value = ''; draw(); await reload(); }
  const forms = networkForms({ api, editorHost: content, current: () => state, networks: () => networks, alias: () => alias, select, reload, notify: say });
  async function openTool(feature) {
    // Chatrooms mount right inside the Networks centre view; Plans, Curriculum, Atlas & News switch to their scoped centre views.
    if (feature === 'community') {
      await closeTool();
      toolStage.hidden = false;
      activeTool = await networkFeatures({ api, id: selected, view: 'community', host: toolStage, name: state?.profile?.name || 'Network', backLabel: '‹ Network', back: () => closeTool(), notify: say });
      return;
    }
    await closeTool();
    hide(); await centreViews.open(feature);
    const detail = { id: selected, feature, wait: [] }; window.dispatchEvent(new CustomEvent('integra:network-view', { detail })); await Promise.all(detail.wait);
  }
  const view = { networks: () => networks, state: () => state, notes: () => notes, id: () => selected, name: () => networkEntry(networks, selected)?.name, paused: () => networkEntry(networks, selected)?.paused,
    go: next => { page = next; item = null; search.value = ''; draw(); }, open: id => { item = id; draw(); }, back: () => { item = null; draw(); }, select, reload,
    tools: TOOLS.map(([id]) => id), openTool, publishCurrent: () => publish(selected), drop: { api, current: () => state, forms, notify: say } };
  const pages = networkPages({ host: content, api, forms, notify: say, view });
  function draw() {
    tabs.replaceChildren(); membership.replaceChildren(); manage.replaceChildren();
    const ready = !!state?.profile && !state.collection, query = search.value.trim();
    choose.hidden = !selected; name.textContent = state?.profile?.name || networkEntry(networks, selected)?.name || 'Networks';
    name.hidden = false; finder.hidden = tabs.hidden = !ready; foot.hidden = !selected;
    if (ready) for (const [id, label] of PAGES) {
      const here = id === page && !query, b = button(label, () => view.go(id));
      b.classList.toggle('is-on', here); b.setAttribute('aria-current', here ? 'page' : 'false'); tabs.append(b);
    }
    if (selected && !state?.collection && api.leave) {
      const leaveBtn = button(state?.parentId ? 'Leave workspace' : 'Leave network', safe(async () => {
        const id = selected, result = await api.leave(id);
        if (result?.left && selected === id) { say(''); await select(null); }
      }), 'net-leave-inline');
      membership.append(leaveBtn);
    }
    if (ready && api.invite && !state.blocked) manage.append(button('Copy invite', safe(async () => { await api.invite(selected); say('Invite copied'); })));
    if (ready && api.configure && state.canManage) manage.append(button('Settings', forms.settings));
    pages.draw({ page, selected: item, query, networks: networks.length });
  }
  function hide({ stepBack = false } = {}) {
    if (pane.hidden) return;
    const writing = content.querySelector('.net-editor-workspace');
    if (stepBack && writing) { writing.requestClose(); return; }
    if (stepBack && activeTool) { closeTool(); return; }
    if (activeTool) closeTool();
    const restoreFocus = pane.contains(document.activeElement);
    pages.destroy(); pane.hidden = true; onVisibility(false); centreViews.sync();
    if (restoreFocus && returnFocus?.isConnected) returnFocus.focus();
    returnFocus = null;
  }
  async function show(targetId = null) {
    const opening = pane.hidden;
    if (opening) { returnFocus = document.activeElement; await beforeShow(); }
    pane.hidden = false; onVisibility(true); say(''); centreViews.sync();
    if (opening) {
      motion(pane, [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 220 });
      close.focus();
    }
    if (typeof targetId === 'string' && targetId) { await select(targetId); return; }
    await reload();
  }
  window.addEventListener('integra:vault-opened', () => { closeTool(); hide(); });
  window.addEventListener('integra:open-network', event => {
    const targetId = typeof event.detail === 'string' ? event.detail : null;
    centreViews.open('networks').then(() => { if (targetId) return select(targetId); }).catch(e => say(e.message));
  });
  search.addEventListener('input', () => { item = null; draw(); });
  search.addEventListener('keydown', event => { if (event.key === 'Escape' && search.value) { event.stopPropagation(); search.value = ''; draw(); } });
  api.onChanged(() => { if (!pane.hidden && !document.querySelector('.net-dialog[open]')) reload().catch(e => say(e.message)); });
  window.addEventListener('keydown', event => { if (event.key === 'Escape' && !pane.hidden && !document.querySelector('dialog[open]')) { hide({ stepBack: true }); event.preventDefault(); } });
  centreViews.register({ id: 'networks', label: 'Networks', titlebar: false, open: () => show(), close: () => hide(), isOpen: () => !pane.hidden });
  return { show: () => centreViews.open('networks'), hide, toggle: () => centreViews.toggle('networks'), element: pane };
}
