import { el } from './networkElements.js';
import { networkFeatures } from './networkFeatures.js';
import { networkDestinations } from './networkCatalog.js';
// A separate scope inside each familiar solo-vault view. The solo Vault never changes.
export function networkVariants({ api, section, feature, onPersonal = async () => {}, notify = () => {} }) {
  if (!api.networks?.feature) return { refresh: async () => {}, save: async () => {} };
  const strip = el('nav', 'network-variant-strip'); strip.hidden = true; strip.setAttribute('aria-label', `${feature} source`);
  const label = el('label', null, 'Source'), select = el('select'); select.setAttribute('aria-label', `${feature} source`);
  label.append(select); const status = el('span', 'network-variant-status'); strip.append(label, status);
  const host = el('div', 'network-variant-host'); host.hidden = true;
  const personal = [...section.children]; section.prepend(strip); section.append(host);
  let networks = [], selected = '', oldPage = null, instance = null, ticket = 0, original = new Map();
  async function choose(id) {
    const current = ++ticket;
    await instance?.save?.(); await instance?.close?.(); instance = null;
    selected = id; select.value = id;
    if (!id) {
      host.hidden = true; for (const [node, hidden] of original) node.hidden = hidden; original.clear();
      section.classList.remove('network-variant-active'); if (oldPage != null) section.dataset.page = oldPage; else delete section.dataset.page; status.textContent = ''; await onPersonal(); return;
    }
    const network = networks.find(n => n.id === id);
    if (!network) throw new Error('This network is no longer available');
    for (const node of personal) { if (!original.has(node)) original.set(node, node.hidden); node.hidden = true; }
    if (!section.classList.contains('network-variant-active')) oldPage = section.dataset.page ?? null; section.dataset.page = 'network'; section.classList.add('network-variant-active'); host.hidden = false;
    status.textContent = network.cacheReady ? 'Available offline' : 'Waiting to sync';
    const next = await networkFeatures({ api: api.networks, id, view: feature, host, name: `Network · ${network.name}`, backLabel: 'This vault', back: () => choose('').catch(e => notify(e.message)), notify });
    if (current !== ticket) { await next.close(); return; }
    instance = next;
  }
  async function refresh() {
    const result = await api.networks.list(); networks = networkDestinations(result.networks);
    const own = el('option', null, 'This vault'); own.value = '';
    select.replaceChildren(own, ...networks.map(n => { const option = el('option', null, `Network · ${n.name}${n.cacheReady ? ' · available offline' : ' · syncing'}`); option.value = n.id; return option; }));
    strip.hidden = networks.length === 0; select.value = selected;
    if (selected && !networks.some(n => n.id === selected)) await choose('');
    if (selected) { for (const node of personal) node.hidden = true; host.hidden = false; }
  }
  select.addEventListener('change', () => choose(select.value).catch(e => notify(e.message)));
  window.addEventListener('integra:network-view', event => {
    if (event.detail.feature !== feature) return;
    const work = refresh().then(() => choose(event.detail.id)); event.detail.wait.push(work); work.catch(e => notify(e.message));
  });
  api.networks.onChanged(() => refresh().catch(e => notify(e.message)));
  api.app?.onFlush(() => instance?.save?.());
  refresh().catch(() => {});
  return { refresh, choose, get active() { return !!selected; }, save: async () => instance?.save?.() };
}
