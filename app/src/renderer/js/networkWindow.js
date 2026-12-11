import { applyFonts } from './appearanceSettings.js';
import { themeOf } from './looks.js';
import { el, button } from './networkElements.js';
import { networksView } from './networks.js';
import { networkFeatures } from './networkFeatures.js';
import { networkIcon } from './networkIcons.js';
import { TOOLS } from './networkPlaces.js';
const api = window.integra;
document.body.dataset.platform = api.platform;
function appearance(prefs) {
  applyFonts(prefs.fonts);
  const theme = themeOf(prefs), root = document.documentElement;
  if (prefs.palette === 'dark') root.dataset.palette = 'dark'; else delete root.dataset.palette;
  if (theme.id) root.dataset.theme = theme.id; else delete root.dataset.theme;
  if (prefs.density) root.dataset.density = prefs.density; else delete root.dataset.density;
  if (prefs.logo === 'emblem') root.dataset.logo = 'emblem'; else delete root.dataset.logo;
  root.style.removeProperty('background');
}
api.prefs.get().then(appearance).catch(() => {});
api.prefs.onChanged?.(appearance);
const data = (tag, id, cls) => { const node = el(tag, cls); node.dataset.net = id; return node; };
const root = el('section', 'networks'); root.setAttribute('aria-label', 'Networks');
const sidebar = el('aside', 'net-sidebar');
const label = (text) => el('h2', 'net-nav-label', text);
const choose = data('button', 'choose-network', 'net-network-back'); choose.append(networkIcon('back'), el('span', null, 'All networks'));
const tabs = data('nav', 'tabs', 'net-nav'); tabs.setAttribute('aria-label', 'Network pages');
const toolsLabel = label('Tools'), tools = el('nav', 'net-nav net-tool-nav'); tools.hidden = toolsLabel.hidden = true; tools.setAttribute('aria-label', 'Network tools');
// The two ways into a network, together and in one place.
const foot = data('div', 'foot', 'net-sidebar-foot'), create = data('button', 'create'), join = data('button', 'join');
create.textContent = 'Create'; create.title = 'Create a network'; join.textContent = 'Join'; join.title = 'Join a network with an invite';
foot.append(create, join);
// Leaving is always in the same place while a network is open, never behind settings an ordinary member cannot see.
const leave = data('button', 'leave', 'net-leave'); leave.hidden = true;
sidebar.append(choose, tabs, toolsLabel, tools, foot, leave);
const main = el('div', 'net-main'), toolbar = el('header', 'net-toolbar'), actions = el('div', 'net-toolbar-actions');
const breadcrumb = data('span', 'breadcrumb');
const finder = el('label', 'net-search'), search = data('input', 'search'); search.type = 'search'; search.placeholder = 'Find in this network'; search.setAttribute('aria-label', search.placeholder);
finder.append(networkIcon('search'), search); finder.hidden = true;
const refresh = data('button', 'refresh', 'net-icon-button'); refresh.append(networkIcon('refresh')); refresh.title = 'Refresh network'; refresh.setAttribute('aria-label', 'Refresh network');
const settings = data('button', 'settings', 'net-icon-button'); settings.append(networkIcon('settings')); settings.title = 'Network settings'; settings.setAttribute('aria-label', 'Network settings'); settings.hidden = true;
const invite = data('button', 'invite', 'net-primary'); invite.textContent = 'Copy invite'; invite.hidden = true;
actions.append(refresh, settings, invite); toolbar.append(breadcrumb, finder, actions);
const status = data('div', 'status', 'net-status'); status.setAttribute('role', 'status');
const content = data('section', 'content', 'net-content net-pages'); content.setAttribute('aria-label', 'Network content');
main.append(toolbar, status, content); root.append(sidebar, main);
const native = el('div', 'net-native'); native.hidden = true; root.append(native); document.getElementById('network-root').append(root);
let feature = null, opening = 0;
const mark = tool => { if (tool) root.dataset.tool = tool; else delete root.dataset.tool; for (const b of tools.children) b.setAttribute('aria-current', b.dataset.tool === tool ? 'page' : 'false'); };
async function back() { opening++; mark(null); await feature?.close(); feature = null; native.hidden = true; main.hidden = false; await view.reload(); }
const notify = text => { status.textContent = text; };
async function openFeature(id, target, name) {
  const ticket = ++opening;
  await feature?.close(); feature = null;
  native.hidden = false; main.hidden = true;
  mark(target);
  try {
    const next = await networkFeatures({ api: api.networks, id, view: target, host: native, name, back: () => back().catch(e => notify(e.message)), notify });
    if (ticket !== opening) { await next.close(); return; }
    feature = next;
  } catch (e) { await back(); notify(e.message); }
}
const view = networksView({ root, api: api.networks, openFeature, onNetworkChange: name => {
  const text = name || 'Networks';
  const title = document.querySelector('.net-active-network'); title.textContent = text; title.title = text;
  document.title = `${text} · Integra`;
}, onSection: () => { if (!native.hidden) back().catch(e => notify(e.message)); } });
api.networks.onSelect((id, tool) => { back().then(() => view.select(id)).then(() => tool && openFeature(id, tool, view.name())).catch(e => notify(e.message)); });
api.networks.onLeft(id => { if (view.current() === id || !view.current()) { mark(null); native.hidden = true; main.hidden = false; feature?.close().catch(() => {}); feature = null; view.select(null).catch(e => notify(e.message)); } });
for (const [id, label] of TOOLS) {
  const b = button('', () => { const current = view.current(); if (current) openFeature(current, id, view.name()).catch(e => notify(e.message)); });
  b.dataset.tool = id; b.append(networkIcon(id), el('span', null, label)); tools.append(b);
}
const sync = () => { tools.hidden = toolsLabel.hidden = tabs.hidden; };
api.networks.onChanged(sync);
new MutationObserver(sync).observe(tabs, { attributes: true, attributeFilter: ['hidden'] });
api.app.onFlush(async () => { if (document.querySelector('.net-dialog[open]')) throw new Error('Finish or cancel the open network draft before closing.'); await feature?.save?.(); });
window.addEventListener('resize', () => window.dispatchEvent(new CustomEvent('networks:resize')));
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !document.querySelector('dialog[open]') && !native.hidden) { event.preventDefault(); back().catch(e => notify(e.message)); }
});
