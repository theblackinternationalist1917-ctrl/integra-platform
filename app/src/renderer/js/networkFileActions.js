import { menu } from './contextMenu.js';
import { el, field, dialog, button } from './networkElements.js';
import { networkIcon } from './networkIcons.js';
import { networkDestinations } from './networkCatalog.js';
import { networkForms } from './networkForms.js';

export function networkFileKinds(path) {
  if (!path) return [];
  const kinds = [];
  if (/\.(md|markdown|txt)$/i.test(path)) kinds.push(['core', 'Publish as core document…']);
  if (/\.(md|markdown|txt|pdf|docx|xlsx|csv|slides)$/i.test(path)) kinds.push(['document-template', 'Publish as document template…']);
  for (const [pattern, kind, label] of [
    [/\.integravault$/i, 'vault-template', 'Publish as vault template…'],
    [/\.(integraboard|integraplan)$/i, 'plan', 'Publish as plan…'],
    [/\.integracourse$/i, 'curriculum', 'Publish as curriculum…'],
    [/\.integraatlas$/i, 'atlas', 'Publish as atlas…'],
    [/\.(md|opml|xml)$/i, 'feeds', 'Publish as feed set…'],
  ]) if (pattern.test(path)) kinds.push([kind, label]);
  return kinds;
}

/** File actions stay in the shared header, including when a PDF or another reader is open. */
export function networkFileActions({ api, getCurrent, publish, openNetworks, notify }) {
  const entry = button('', openMenu); entry.id = 'network-file-actions';
  entry.title = 'Network actions'; entry.setAttribute('aria-label', 'Network actions');
  entry.setAttribute('aria-haspopup', 'menu'); entry.append(networkIcon('network'));
  document.getElementById('toggle-right').before(entry);
  const safe = work => () => Promise.resolve().then(work).catch(e => notify(e.message));
  function openMenu() {
    const path = getCurrent(), { left, bottom } = entry.getBoundingClientRect();
    menu(left, bottom + 4, [
      ...(path ? [
        { label: path.split(/[\\/]/).pop(), disabled: true },
        { label: 'Publish to network…', run: () => publish(path) },
        ...networkFileKinds(path).map(([kind, label]) => ({ label, run: safe(() => resource(path, kind)) })),
        '-',
      ] : []),
      { label: 'Open Networks', run: safe(openNetworks) },
    ]);
  }
  async function resource(path, kind) {
    const result = await api.list();
    const states = await Promise.all(networkDestinations(result.networks).map(n => api.state(n.id)));
    const destinations = states.filter(s => s.profile && s.canEdit && !s.blocked);
    if (!destinations.length) { notify('Contributor access required.'); await openNetworks(); return; }
    const d = dialog('Choose a network', path.split(/[\\/]/).pop());
    const network = field('Network'), select = el('select');
    for (const state of destinations) {
      const option = el('option', null, state.parentName ? `${state.parentName} / ${state.profile.name}` : state.profile.name);
      option.value = state.id; select.append(option);
    }
    network.input.replaceWith(select); d.body.append(network.wrapper); d.submit.textContent = 'Continue';
    d.form.addEventListener('submit', event => {
      event.preventDefault(); const state = destinations.find(s => s.id === select.value);
      d.node.close();
      safe(async () => {
        const token = crypto.randomUUID(); await api.registerDrag({ token, paths: [path] });
        const seed = await api.prepareDrop(state.id, kind, token);
        const forms = networkForms({ api, current: () => state, alias: () => result.alias,
          reload: async () => notify('Published'), select: async () => {}, notify });
        forms.resource(kind, null, seed);
      })();
    });
  }
  return entry;
}
