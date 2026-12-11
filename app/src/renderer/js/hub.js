import { centreViews } from './centreViews.js';
import { hubCommons } from './hubCommons.js';

export function setupHub({ api, setStatus, openAssistant }) {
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
  for (const [label, id] of [['Notes', null], ['Plans', 'goals'], ['Curriculum', 'curriculum'], ['Atlas', 'atlas'], ['News', 'news'], ['Browser', 'browser']]) {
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
  section.append(heading, title, items, networks);
  const commons = hubCommons({ section, kernelApi: api.kernel, setStatus });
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
      navigation.hidden = false;
      sidebar.classList.add('showing-hub');
      button.setAttribute('aria-pressed', 'true');
      commons.close();
      commons.refresh();
      refresh().catch(error => setStatus(error.message));
    },
    close, isOpen: () => visible,
  });
  api.networks.onChanged(() => { if (visible) refresh().catch(error => setStatus(error.message)); });
}
