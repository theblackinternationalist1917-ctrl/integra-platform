import { centreViews } from './centreViews.js';

export function setupHub() {
  const button = document.getElementById('toggle-hub');
  const section = document.createElement('section');
  section.className = 'platform-hub';
  section.hidden = true;
  section.setAttribute('aria-label', 'Home');
  const heading = document.createElement('h1');
  heading.textContent = 'Integra';
  const title = document.createElement('h2');
  title.textContent = 'Workspaces';
  const items = document.createElement('div');
  items.className = 'platform-hub-items';
  for (const [label, id] of [['Notes', null], ['Plans', 'goals'], ['Curriculum', 'curriculum'], ['Atlas', 'atlas'], ['News', 'news'], ['Browser', 'browser']]) {
    const item = document.createElement('button');
    item.type = 'button';
    item.textContent = label;
    item.addEventListener('click', () => id ? centreViews.open(id) : centreViews.close('hub'));
    items.append(item);
  }
  section.append(heading, title, items);
  document.querySelector('.center').append(section);
  let visible = false;
  const close = () => {
    visible = false;
    section.hidden = true;
    button.setAttribute('aria-pressed', 'false');
  };
  centreViews.register({
    id: 'hub', button, label: 'Home',
    open() { visible = true; section.hidden = false; button.setAttribute('aria-pressed', 'true'); },
    close, isOpen: () => visible,
  });
  document.getElementById('tree').addEventListener('click', () => {
    if (visible) centreViews.close('hub');
  });
}
