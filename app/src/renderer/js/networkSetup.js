import { networkCompact } from './networkCompact.js';
import { el, field, dialog } from './networkElements.js';
import { networkDestinations } from './networkCatalog.js';
import { registerNetworkDrags } from './networkDrops.js';
import { networkFileActions } from './networkFileActions.js';
export function networkSetup({ api, setStatus, getCurrent, beforeShow }) {
  const panel = networkCompact({ api: api.networks, publish: id => publication(id), notify: setStatus, beforeShow });
  networkFileActions({ api: api.networks, getCurrent, publish: path => publication(null, path).catch(e => setStatus(e.message)), openNetworks: panel.show, notify: setStatus });
  registerNetworkDrags(api.networks, setStatus);
  // A shared note chosen in Networks opens with its workspace: the note rides on the event.
  api.networks.onWorkspaceOpened((root, note) => window.dispatchEvent(Object.assign(new CustomEvent('integra:vault-opened', { detail: root }), { note })));
  api.app?.onFlush(() => { if (document.querySelector('.net-dialog[open]')) throw new Error('Finish or cancel the open network draft before closing.'); });
  async function publication(preferred = null, selectedPath = null) {
    const path = selectedPath || getCurrent();
    if (!path) { await panel.show(); setStatus('Choose a file to publish'); return; }
    const detail = { wait: [] }; window.dispatchEvent(new CustomEvent('integra:vault-leaving', { detail })); await Promise.all(detail.wait);
    const networks = networkDestinations((await api.networks.list()).networks);
    if (!networks.length) { await panel.show(); setStatus('Join or create a network'); return; }
    const d = dialog('Publish to network', path.split('/').pop());
    const network = field('Network'); const select = el('select');
    for (const n of networks) { const option = el('option', null, n.name); option.value = n.id; select.append(option); }
    if (preferred) select.value = preferred;
    network.input.replaceWith(select);
    const title = field('Title', { value: path.split('/').pop().replace(/\.[^.]+$/, '') }), body = field('Description', { multiline: true, max: 100000 });
    d.body.append(network.wrapper, title.wrapper, body.wrapper); d.submit.textContent = 'Publish selected file';
    d.form.addEventListener('submit', e => { e.preventDefault(); d.run(async () => { await api.networks.publishFromVault(select.value, { path, title: title.input.value, body: body.input.value }); setStatus('Published'); }); });
  }
  return { ...panel, publish: path => publication(null, path).catch(e => setStatus(e.message)) };
}
