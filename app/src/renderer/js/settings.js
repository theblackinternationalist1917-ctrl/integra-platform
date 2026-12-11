/*
 * The Settings window: a menu of sections, and a page behind each.
 *
 *   Vaults              — the remembered vaults, opening, creating and joining one (vaultSettings.js)
 *   AI                  — the assistant: provider, keys and models, then the instructions it works
 *                         under — saved ones (this vault, every vault) and this conversation's
 *                         (instructionsSettings.js), and the Save that belongs to the provider form
 *   System One          — the models that check and read for it: verifier, web pages, search (Save)
 *   Editor              — how notes are edited (editorSettings.js)
 *   Passcode            — the passcode asked at launch: set, change, remove (passcodeSettings.js)
 *   Appearance          — theme, logo and fonts (appearanceSettings.js)
 *   Keyboard shortcuts  — every app shortcut, each one changeable (keysSettings.js)
 *   Updates             — what Integra is built on, and upgrading it (updatesSettings.js)
 *
 * Pages are built when first opened, not up front: the AI page checks saved keys and the
 * engine for their state, and nobody changing a font should wait on either. Each page is rows
 * from settingRows.js; settings.css styles them.
 */
import { settingsForm, plainError } from './assistantSettings.js';
import { vaultsPage } from './vaultSettings.js';
import { editorPage } from './editorSettings.js';
import { appearancePage } from './appearanceSettings.js';
import { keysPage } from './keysSettings.js';
import { passcodePage } from './passcodeSettings.js';
import { updatesPage } from './updatesSettings.js';
import { memoryPage } from './memorySettings.js';
import { instructionsPage } from './instructionsSettings.js';
import { skillsPage } from './skillsSettings.js';
import { modelRolesPage } from './modelRolesSettings.js';
import { systemOnePage } from './systemOneSettings.js';
import { servingPage } from './servingSettings.js';
import { el, button } from './settingRows.js';
import { pluginsPage } from './pluginSettings.js';

const SECTIONS = [
  ['sync', 'Background sync', 'Sync while windows are closed'],
  ['vaults', 'Vaults', 'Vaults and save locations'],
  ['ai', 'Provider and instructions', 'Provider, model, and saved instructions'],
  ['skills', 'Skills', 'Reusable assistant instructions'],
  ['memory', 'Memory', 'Saved facts and sources'],
  ['roles', 'Execution', 'Models, delegation, and task limits'],
  ['systemOne', 'Sources and checks', 'Verification, web reading, and search'],
  ['editor', 'Editor', 'Editing mode, page width, and spelling'],
  ['passcode', 'Passcode', 'Passcode, recovery, and automatic locking'],
  ['appearance', 'Appearance', 'Theme, layout, and fonts'],
  ['shortcuts', 'Keyboard shortcuts', 'Shortcut assignments'],
  ['plugins', 'Plugins', 'Installed plugins and permissions'],
  ['updates', 'Updates', 'Versions and software updates'],
];

const GROUPS = [
  ['workspace', 'Workspace', 'Vaults, sync, security, and plugins', ['vaults', 'sync', 'passcode', 'plugins']],
  ['assistant', 'AI', 'Providers, models, and instructions', ['ai', 'roles', 'systemOne', 'skills', 'memory']],
  ['writing', 'Editor', 'Editing preferences and shortcuts', ['editor', 'shortcuts']],
];

/**
 * AI: the shared assistant form with its own Save, then the instructions the assistant works
 * under — saved ones (this vault, every vault) and this conversation's, from instructionsSettings.js.
 * Instructions live here and only here: the panel says an instruction was kept, and opens this page.
 */
async function aiPage(api) {
  const fields = await settingsForm(api);
  const form = el('form', 'assistant-settings');
  const status = el('p'); status.setAttribute('role', 'status');
  const save = el('button', 'settings-save', 'Save'); save.type = 'submit';
  form.append(fields.element, save, status);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    try { await fields.save(); status.textContent = 'Saved'; } catch (e) { status.textContent = plainError(e); }
  });
  // Its own forms, so it cannot be inside the provider's: the page is the two side by side.
  const instructions = instructionsPage(api);
  const page = el('div', 'ai-page');
  page.append(form, instructions);
  page.cleanup = () => { fields.clear(); instructions.cleanup?.(); };
  return page;
}

/** Open Settings on its menu. `api` is the assistant's bridge, for the AI page. */
export function openSettings(api, initialPage = null) {
  document.querySelector('.settings-dialog')?.remove();
  const integra = window.integra;
  const dialog = el('dialog', 'settings-dialog'); dialog.tabIndex = -1;
  const close = () => dialog.close();
  let navigation = 0, disposed = false, cleanupPage = null;
  const clearPage = () => { cleanupPage?.(); cleanupPage = null; };
  const pages = {
    sync: integra.serving && (()=>servingPage(integra.serving,integra.vaultAI)),
    vaults: () => vaultsPage(integra, close),
    ai: () => aiPage(api),
    skills: api?.skills && (() => skillsPage(api)),
    memory: () => memoryPage(api, integra.vault),
    roles: () => modelRolesPage(api, id => showPage(id)),
    systemOne: () => systemOnePage(api),
    editor: () => editorPage(integra.prefs),
    passcode: integra.keys && (() => passcodePage(integra.keys)),
    appearance: () => appearancePage(integra.prefs),
    shortcuts: () => keysPage(integra.prefs, integra.platform),
    plugins: integra.plugins && (() => pluginsPage(integra.plugins, { onChange: result => document.dispatchEvent(new CustomEvent('integra:plugins', { detail: result })) })),
    updates: integra.updates && (() => updatesPage(integra.updates)),
  };
  // Instructions are a part of the AI page now; an entry point that still names them lands there.
  const resolve = id => (id === 'instructions' ? 'ai' : id);

  // The head is the same on every page; only the back arrow comes and goes.
  const head = el('header', 'settings-head');
  let parentGroup = null, inGroup = false;
  const back = button('‹', () => showMenu(inGroup ? null : parentGroup), 'settings-icon'); back.setAttribute('aria-label', 'Back to Settings');
  const title = el('h3');
  const shut = button('×', close, 'settings-icon settings-close'); shut.setAttribute('aria-label', 'Close');
  head.append(back, title, shut);
  const scroll = el('div', 'settings-scroll');

  const showMenu = (groupId = null) => {
    navigation++; clearPage(); parentGroup = groupId; inGroup = Boolean(groupId);
    const group = GROUPS.find(g => g[0] === groupId);
    back.hidden = !group; title.textContent = group?.[1] || 'Settings';
    const menu = el('nav', 'settings-menu'); menu.setAttribute('aria-label', title.textContent);
    const entries = group ? group[3].map(id => SECTIONS.find(s => s[0] === id)) : [
      ...GROUPS, ...SECTIONS.filter(s => ['appearance', 'updates'].includes(s[0])),
    ];
    for (const [id, name, hint, children] of entries) {
      if (!children && !pages[id]) continue;
      const b = button('', () => children ? showMenu(id) : showPage(id, name));
      b.dataset.section = id;
      b.append(el('strong', null, name), el('small', null, hint), el('span', 'chevron', '›'));
      menu.append(b);
    }
    scroll.replaceChildren(menu); scroll.scrollTop = 0;
  };

  const showPage = async (id, name) => {
    const mine = ++navigation; clearPage();
    const key = resolve(id);
    parentGroup = GROUPS.find(g => g[3].includes(key))?.[0] || null; inGroup = false;
    back.hidden = false; title.textContent = name || SECTIONS.find(s => s[0] === key)?.[1] || 'Settings';
    const loading = el('p', null, 'Loading…'); loading.setAttribute('role', 'status');
    scroll.replaceChildren(loading);
    try {
      const page = await pages[key]();
      if (disposed || mine !== navigation) { page.cleanup?.(); return; }
      cleanupPage = page.cleanup; scroll.replaceChildren(page); scroll.scrollTop = 0;
    } catch (e) { if (!disposed && mine === navigation) scroll.replaceChildren(el('p', null, plainError(e))); }
  };

  dialog.append(head, scroll); document.body.append(dialog);
  dialog.addEventListener('close', () => { disposed = true; navigation++; clearPage(); dialog.remove(); });
  dialog.addEventListener('click', event => { if (event.target === dialog) close(); });
  showMenu();
  if (initialPage && pages[resolve(initialPage)]) showPage(resolve(initialPage));
  dialog.showModal(); dialog.focus();
  return dialog;
}
