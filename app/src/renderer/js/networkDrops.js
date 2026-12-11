import { el, button } from './networkElements.js';
export const NETWORK_DRAG = 'application/x-integra-network-drag';
const PATHS = 'application/x-integra-paths';
const LABELS = { work: 'Publication', core: 'Core document', 'document-template': 'Document template', 'vault-template': 'Vault template' };
export function registerNetworkDrags(api, notify) {
  document.addEventListener('dragstart', event => {
    if (event.defaultPrevented || !event.dataTransfer?.types.includes(PATHS)) return;
    try {
      const paths = JSON.parse(event.dataTransfer.getData(PATHS)), token = crypto.randomUUID();
      event.dataTransfer.setData(NETWORK_DRAG, token);
      api.registerDrag({ token, paths }).catch(e => notify(e.message));
    } catch (e) { notify(e.message); }
  });
}
export function bindNetworkDrop(node, kind, { api, current, forms, notify }) {
  const carries = event => [...(event.dataTransfer?.types || [])].some(type => type === NETWORK_DRAG || type === PATHS);
  node.dataset.networkDrop = kind;
  node.addEventListener('dragover', event => { if (!carries(event)) return; event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy'; node.classList.add('is-network-drop'); });
  node.addEventListener('dragleave', event => { if (!node.contains(event.relatedTarget)) node.classList.remove('is-network-drop'); });
  node.addEventListener('drop', async event => {
    if (!carries(event)) return; event.preventDefault(); event.stopPropagation(); node.classList.remove('is-network-drop');
    try { const seed = await api.prepareDrop(current().id, kind, event.dataTransfer.getData(NETWORK_DRAG)); forms.resource(kind, null, seed); }
    catch (e) { notify(e.message); }
  });
  return node;
}
export function networkDropTargets(options) {
  const group = el('div', 'net-drop-grid'); group.setAttribute('aria-label', 'Publish files to this network');
  for (const kind of ['work', 'core', 'document-template', 'vault-template']) {
    const target = button('', () => options.forms.resource(kind), 'net-drop-target');
    target.append(el('strong', null, LABELS[kind])); target.title = kind === 'vault-template' ? 'Drop a folder or package' : 'Drop files';
    group.append(bindNetworkDrop(target, kind, options));
  }
  return group;
}
