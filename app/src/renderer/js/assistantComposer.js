import { openSettings } from './settings.js';

/** Custom editorial dark popover mirroring `.plus-menu` so the permissions picker never renders
 *  Windows' default white/blue native `<select>` dropdown or a split focus box. */
function attachModeMenu(assistant) {
  const select = assistant.mode;
  const host = select.parentElement;
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'mode-trigger';
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-label', 'Assistant permissions');
  const text = document.createElement('span');
  trigger.append(text);
  host.append(trigger);

  const menu = document.createElement('div');
  menu.className = 'mode-menu';
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  document.body.append(menu);

  const sync = () => {
    const selected = select.options[select.selectedIndex] || select.options[0];
    text.textContent = selected ? selected.textContent : 'Review changes';
    menu.replaceChildren(...[...select.options].map((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const warn = opt.value === 'full-access' || opt.value === 'vault-full';
      btn.className = `mode-menu-item${opt.value === select.value ? ' is-selected' : ''}${warn ? ' is-warn' : ''}`;
      btn.setAttribute('role', 'menuitemradio');
      btn.setAttribute('aria-checked', String(opt.value === select.value));
      const label = document.createElement('span');
      label.textContent = opt.textContent;
      const dot = document.createElement('span');
      dot.className = 'mode-menu-dot';
      btn.append(label, dot);
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', () => {
        close();
        if (select.value !== opt.value) {
          select.value = opt.value;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
      return btn;
    }));
  };

  const close = () => {
    if (menu.hidden) return;
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  };

  const open = () => {
    sync();
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    const r = trigger.getBoundingClientRect();
    const mw = menu.offsetWidth || 176;
    const mh = menu.offsetHeight || 76;
    menu.style.left = `${Math.round(Math.max(8, Math.min(window.innerWidth - mw - 8, r.left)))}px`;
    menu.style.top = `${Math.round(Math.max(8, r.top - mh - 6))}px`;
    (menu.querySelector('.is-selected') || menu.querySelector('button'))?.focus();
  };

  trigger.addEventListener('mousedown', (e) => e.preventDefault());
  trigger.addEventListener('click', (e) => { e.stopPropagation(); if (menu.hidden) open(); else close(); });
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll('button')], i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { close(); trigger.focus(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    }
  });
  document.addEventListener('mousedown', (e) => { if (!menu.hidden && !menu.contains(e.target) && !trigger.contains(e.target)) close(); });
  window.addEventListener('resize', close);
  select.addEventListener('change', sync);
  new MutationObserver(sync).observe(assistant.controls, { attributes: true, attributeFilter: ['data-mode'] });
  sync();
  return { sync, close };
}

// The same controls move with the layout, preserving permissions, attachments and drafts.
export function assistantComposer(assistant, foot) {
  const box = assistant.prompt.closest('.prompt-box');
  const toolbar = document.createElement('div'); toolbar.className = 'composer-toolbar';
  const actions = document.createElement('div'); actions.className = 'composer-actions';
  const model = document.createElement('button'); model.type = 'button'; model.className = 'composer-model';
  const modelLabel = document.createElement('span'); modelLabel.textContent = 'Choose model'; model.append(modelLabel);
  model.title = 'Configure the assistant model';
  model.setAttribute('aria-label', 'Configure assistant model');
  const send = box.querySelector('#send');
  toolbar.append(actions, model); box.append(toolbar);
  const labels = [...assistant.mode.options].map(option => option.textContent);
  const shortLabels = ['Review changes', 'Full access'];
  const modeMenu = attachModeMenu(assistant);
  let wide = false, reading = false;
  async function refresh() {
    if (!wide || reading) return;
    reading = true;
    try {
      const { settings } = await assistant.api.settings();
      const label = settings?.model;
      modelLabel.textContent = label || 'Choose model';
      model.title = label ? `${label} — change in AI settings` : 'Configure the assistant model';
    } catch { modelLabel.textContent = 'Model settings'; }
    finally { reading = false; }
  }
  model.addEventListener('click', () => {
    const dialog = openSettings(assistant.api, 'ai');
    dialog.addEventListener('close', refresh, { once: true });
  });
  window.addEventListener('focus', refresh);
  assistant.api.onEvent(event => { if (event.type === 'reset') { refresh(); modeMenu.sync(); } });
  const place = value => {
    wide = value;
    modeMenu.close();
    [...assistant.mode.options].forEach((option, i) => { option.textContent = wide ? shortLabels[i] : labels[i]; });
    modeMenu.sync();
    const attach = box.querySelector('.attach-button');
    if (wide) {
      if (attach) actions.prepend(attach);
      actions.append(assistant.controls);
      toolbar.append(send);
      refresh();
    } else {
      foot.append(assistant.controls);
      box.append(send);
      if (attach) box.append(attach);
    }
  };
  assistant.composerLayout = () => place(wide);
  return { place };
}

/** Where the composer's controls sit: inside the prompt when expanded, the picker above it in the side panel. */
export function composerLayout(assistant) {
  const panel = assistant.chat.closest('.panel-right');
  const row = panel.closest('.body-row');
  const composer = assistant.prompt.closest('.composer');
  const foot = document.createElement('div'); foot.className = 'composer-mode';
  composer.prepend(foot);
  const bar = assistantComposer(assistant, foot);
  row.addEventListener('assistant-layout', event => bar.place(event.detail.wide));
  bar.place(row.classList.contains('is-assistant-wide'));
}
