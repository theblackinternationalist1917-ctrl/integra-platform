/* Studio keeps the document in place and opens one tool drawer at a time. */
import { menu } from './contextMenu.js';
import { networkIcon } from './networkIcons.js';
import { icon } from './explorerItems.js';
import { centreViews } from './centreViews.js';

export function studioLayout({ row, files, assistant, wide }) {
  const rail = document.createElement('nav');
  rail.className = 'studio-rail'; rail.setAttribute('aria-label', 'Workspace tools');
  const controls = new Map(), pageButtons = [];
  function tool(id, name, glyph, run, panel = null) {
    const button = document.createElement('button'); button.type = 'button'; button.id = `studio-${id}`;
    button.title = name; button.setAttribute('aria-label', name); button.append(icon(glyph));
    if (panel) { button.setAttribute('aria-controls', panel.id); controls.set(panel, button); }
    button.addEventListener('click', run); rail.append(button); return button;
  }
  const open = (panel, on = true) => {
    panel.dataset.open = on ? 'true' : 'false'; panel.inert = !on;
    if (on) { const other = panel === files ? assistant : files; other.dataset.open = 'false'; other.inert = true; }
    paint();
  };
  const toggle = panel => open(panel, panel.dataset.open !== 'true');
  tool('files', 'Files', 'folder', () => toggle(files), files);
  tool('search', 'Search notes', 'search', () => { open(files); document.getElementById('tree-search').click(); });
  tool('new', 'New note', 'newNote', () => { open(files); document.getElementById('new-note').click(); });
  const networks = tool('networks', 'Networks', 'grid', () => centreViews.toggle('networks'));
  networks.replaceChildren(networkIcon('networkEntry'));
  const pages = document.createElement('div'); pages.className = 'studio-page-tools'; pages.setAttribute('role', 'group'); pages.setAttribute('aria-label', 'Assistant pages'); rail.append(pages);
  for (const [id, label, page, sourceId] of [['notes', 'Quick notes', 'notes'], ['path', 'Up next', 'path'], ['learn', 'Learning', 'learn'], ['schedule', 'Schedule', 'schedule'], ['history', 'Activity history', 'history']]) {
    const source = document.getElementById(sourceId || `view-${id}`);
    const button = tool(id, label, 'note', () => {
      if (assistant.dataset.page === page) { toggle(assistant); return; }
      open(assistant); source.click();
    });
    button.setAttribute('aria-controls', assistant.id);
    const glyph = source.querySelector('svg'); if (glyph) button.replaceChildren(glyph.cloneNode(true));
    pages.append(button); pageButtons.push({ button, source, page, label });
  }
  let tucked = [];
  const more = tool('more', 'More Assistant pages', 'more', () => {
    const r = more.getBoundingClientRect();
    menu(r.right + 8, r.top, tucked.map(({ button, label }) => ({ label, checked: button.getAttribute('aria-pressed') === 'true', run: () => button.click() })));
  });
  more.setAttribute('aria-haspopup', 'menu'); pages.append(more);
  const spacer = document.createElement('span'); spacer.className = 'studio-rail-spacer'; rail.append(spacer);
  const chat = tool('assistant', 'Assistant', 'chat', () => {
    if (assistant.dataset.page) { open(assistant); assistant.querySelector('.activity-back')?.click(); } else toggle(assistant);
  }, assistant);
  const statusSource = document.getElementById('assistant-pill');
  const status = document.createElement('span'); status.className = 'studio-status'; status.setAttribute('aria-hidden', 'true'); chat.append(status);
  const fresh = tool('conversation', 'New conversation', 'newNote', () => { open(assistant); document.getElementById('assistant-new').click(); });
  fresh.replaceChildren(document.querySelector('#assistant-new svg').cloneNode(true));
  const settings = tool('settings', 'Settings', 'more', () => document.getElementById('settings').click());
  const settingsIcon = document.querySelector('#settings svg'); if (settingsIcon) settings.replaceChildren(settingsIcon.cloneNode(true));
  row.prepend(rail);
  let active = false, previous = null;
  function fit() {
    if (!active) return;
    for (const { button, source } of pageButtons) button.hidden = source.classList.contains('is-away');
    more.hidden = true; tucked = [];
    const groupCss = getComputedStyle(pages);
    const css = getComputedStyle(rail), gap = parseFloat(css.rowGap) || 0;
    const other = [...rail.children].filter(node => node !== pages && node !== spacer).reduce((sum,node) => sum + node.getBoundingClientRect().height, 0);
    const available = rail.clientHeight - other - gap * (rail.children.length - 1) - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom) - parseFloat(groupCss.marginTop) - parseFloat(groupCss.marginBottom);
    for (const entry of [...pageButtons].reverse()) {
      if (pages.getBoundingClientRect().height <= available) break;
      if (entry.button.hidden) continue;
      entry.button.hidden = true; tucked.unshift(entry); more.hidden = false;
    }
    more.classList.toggle('is-on', tucked.some(entry => entry.button.getAttribute('aria-pressed') === 'true'));
  }
  function paint() {
    status.dataset.state = statusSource.dataset.state || 'idle';
    chat.title = `Assistant · ${statusSource.title || statusSource.textContent || 'Idle'}`;
    chat.setAttribute('aria-label', chat.title);
    for (const { button, source, page } of pageButtons) {
      const selected = assistant.dataset.open === 'true' && assistant.dataset.page === page;
      button.hidden = source.classList.contains('is-away');
      button.setAttribute('aria-pressed', String(selected)); button.classList.toggle('is-on', selected);
    }
    for (const [panel, button] of controls) {
      const open = panel.dataset.open === 'true';
      button.setAttribute('aria-expanded', String(open)); button.classList.toggle('is-on', open && (panel !== assistant || !assistant.dataset.page));
      panel.inert = active && !open;
    }
    fit();
  }
  function layout() {
    const next = document.documentElement.dataset.layout === 'studio';
    rail.hidden = !next;
    if (next && !active) {
      previous = { files: files.dataset.open, assistant: assistant.dataset.open, wide: wide.wide };
      if (wide.wide) wide.toggle();
      files.dataset.open = assistant.dataset.open = 'false';
    } else if (!next && active) {
      files.dataset.open = previous.files; assistant.dataset.open = previous.assistant;
      if (previous.wide !== wide.wide) wide.toggle();
    }
    active = next; paint();
  }
  new MutationObserver(records => {
    if (active && files.dataset.open === 'true' && assistant.dataset.open === 'true') {
      const last = records.at(-1).target;
      (last === files ? assistant : files).dataset.open = 'false';
    }
    paint();
  }).observe(row, { subtree: true, attributes: true, attributeFilter: ['data-open', 'data-page'] });
  files.addEventListener('click', event => {
    if (!active || event.target.closest('input, button')) return;
    const item = event.target.closest('.row');
    if (item && !['dir', 'pin-group'].includes(item.dataset.kind)) files.dataset.open = 'false';
  });
  row.addEventListener('pointerdown', event => {
    if (!active || !event.target.closest('.editor-host, .empty-state')) return;
    files.dataset.open = assistant.dataset.open = 'false';
  });
  window.addEventListener('keydown', event => {
    if (!active || event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
    if (event.target.closest('input, textarea, [contenteditable="true"]')) return;
    if (files.dataset.open === 'true' || assistant.dataset.open === 'true') {
      files.dataset.open = assistant.dataset.open = 'false'; event.preventDefault();
    }
  });
  const availability = new MutationObserver(paint);
  for (const { source } of pageButtons) availability.observe(source, { attributes: true, attributeFilter: ['class'] });
  new MutationObserver(paint).observe(statusSource, { attributes: true, childList: true, characterData: true, subtree: true });
  new ResizeObserver(fit).observe(rail);
  window.addEventListener('integra:look-changed', layout);
  layout();
}
