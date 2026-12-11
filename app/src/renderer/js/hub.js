import { centreViews } from './centreViews.js';
import { hubCommons } from './hubCommons.js';
import { installedModules } from './installedModules.js';

export function setupHub({ api, edition, setStatus, openAssistant }) {
  const button = document.getElementById('toggle-hub');
  const sidebar = document.querySelector('.panel-left');
  const section = document.createElement('section');
  section.className = 'platform-hub';
  section.hidden = true;
  section.setAttribute('aria-label', 'Home');
  const heading = document.createElement('h1');
  heading.textContent = 'Integra';
  const title = document.createElement('h2');
  title.textContent = 'Workspaces';
  const items = document.createElement('nav');
  items.className = 'platform-hub-items';
  items.setAttribute('aria-label', 'Workspaces');
  for (const [label, id, owner] of [['Notes', null, 'productivity'], ['Plans', 'goals', 'productivity'], ['Curriculum', 'curriculum', 'productivity'], ['Atlas', 'atlas', 'atlas'], ['News', 'news', 'news'], ['Browser', 'browser', 'browser']]) {
    if (!edition.has(owner)) continue;
    const item = document.createElement('button');
    item.type = 'button';
    item.textContent = label;
    item.addEventListener('click', () => id ? centreViews.open(id) : centreViews.close('hub'));
    items.append(item);
  }
  // The Assistant workspace is not a centre view — the panel's own wide layout is the workspace —
  // so its entry hands the open to the shell that owns the panel (assistantWorkspace.js).
  const assistant = document.createElement('button');
  assistant.type = 'button';
  assistant.textContent = 'Assistant';
  assistant.addEventListener('click', () => openAssistant());
  items.append(assistant);
  const networks = document.createElement('button');
  networks.type = 'button';
  networks.className = 'platform-hub-networks';
  networks.textContent = 'Explore networks';
  networks.addEventListener('click', () => centreViews.open('networks'));
  section.append(heading, title, items);
  if (edition.has('community')) section.append(networks);
  const modules = installedModules(api.modules);
  section.append(modules.node);
  const commons = hubCommons({ section, kernelApi: api.kernel, setStatus, onBack: modules.refresh });
  document.querySelector('.center').append(section);

  const navigation = document.createElement('nav');
  navigation.className = 'platform-hub-sidebar';
  navigation.hidden = true;
  navigation.setAttribute('aria-label', 'Communities');
  const navTitle = document.createElement('h2');
  navTitle.textContent = 'Communities';
  const list = document.createElement('div');
  navigation.append(navTitle, list);
  sidebar.append(navigation);
  let visible = false;
  let generation = 0;
  async function refresh() {
    if (!edition.has('community')) return;
    const request = ++generation;
    const result = await api.networks.list();
    if (!visible || request !== generation) return;
    list.replaceChildren();
    for (const network of result.networks || []) {
      const item = document.createElement('button');
      item.type = 'button';
      item.textContent = network.name;
      item.addEventListener('click', () => window.dispatchEvent(new CustomEvent('integra:open-network', { detail: network.id })));
      list.append(item);
    }
  }
  const close = () => {
    visible = false;
    generation++;
    commons.close();
    modules.close();
    section.hidden = true;
    navigation.hidden = true;
    sidebar.classList.remove('showing-hub');
    button.setAttribute('aria-pressed', 'false');
  };
  centreViews.register({
    id: 'hub', button, label: 'Home',
    open() {
      visible = true;
      section.hidden = false;
      navigation.hidden = !edition.has('community');
      sidebar.classList.add('showing-hub');
      button.setAttribute('aria-pressed', 'true');
      commons.close();
      commons.refresh();
      modules.refresh();
      refresh().catch(error => setStatus(error.message));
    },
    close, isOpen: () => visible,
  });
  if (edition.has('community')) api.networks.onChanged(() => { if (visible) refresh().catch(error => setStatus(error.message)); });
}
