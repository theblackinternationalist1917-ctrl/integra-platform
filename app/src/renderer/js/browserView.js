import { el, icon } from './explorerItems.js';
import { bookmarkButton } from './bookmarks.js';
import { centreViews } from './centreViews.js';
import { browserReader } from './browserReader.js';

export function browserView({ api, keymap }) {
  const center = document.querySelector('.center');
  const globe = document.getElementById('toggle-browser');
  const root = el('section', 'web-browser');
  root.hidden = true;
  root.setAttribute('aria-label', 'Web browser');
  const toolbar = el('form', 'web-toolbar');
  const address = el('input');
  address.placeholder = 'Search or enter a web address';
  address.setAttribute('aria-label', 'Search or web address');
  const viewport = el('div', 'web-viewport');
  const home = el('div', 'web-home');
  const search = el('form', 'web-search');
  const query = el('input');
  query.placeholder = 'Search the web';
  query.setAttribute('aria-label', 'Search the web');
  const submit = el('button', '', 'Search'); submit.type = 'submit';
  submit.setAttribute('aria-label', 'Search the web');
  submit.replaceChildren(icon('forward'));
  search.append(icon('search'), query, submit);
  const logo = el('span', 'logo logo-hero web-logo');
  logo.setAttribute('role', 'img'); logo.setAttribute('aria-label', 'Integra');
  home.append(logo, search);
  const notice = el('div', 'web-notice'); notice.setAttribute('role', 'status');
  let open = false, remote = false, release, saving = false;
  const reader = browserReader({ viewport, load: url => api.browser.action('reading', url),
    onChange: () => {
      readView.setAttribute('aria-pressed', String(Boolean(reader.current())));
      boundsNow();
      document.dispatchEvent(new Event('integra:browser-reading-changed'));
    },
    onError: message => { notice.textContent = message; },
  });
  const button = (label, run) => {
    const b = el('button', '', label); b.type = 'button'; const glyph = { '←': 'back', '→': 'forward', '↻': 'reload', '⌂': 'home', '×': 'close' }[label];
    if (glyph) b.replaceChildren(icon(glyph));
    b.title = glyph || label; b.setAttribute('aria-label', label); b.addEventListener('click', run); toolbar.append(b); return b;
  };
  const back = button('←', () => { reader.close(); return api.browser.action('back'); }); back.setAttribute('aria-label', 'Back');
  const forward = button('→', () => { reader.close(); return api.browser.action('forward'); }); forward.setAttribute('aria-label', 'Forward');
  button('↻', () => { reader.close(); return api.browser.action('reload'); }).setAttribute('aria-label', 'Reload');
  // What main last placed: null (hidden) or the rectangle. Only a change is sent, so the observers below —
  // which fire on every frame of any panel animation — cost nothing while the pane is shut or still.
  let shown = null;
  function place(rect) {
    const key = rect && ['x', 'y', 'width', 'height'].map((k) => Math.round(rect[k])).join(',');
    if (key === shown) return;
    shown = key;
    api.browser.show(rect).catch(e => { shown = undefined; if (rect) notice.textContent = e.message; });
  }
  function hideRemote() { place(null); }
  function alignHome() {
    if (!open) return;
    const reference = document.querySelector('#empty-state .logo-hero');
    const frame = root.getBoundingClientRect();
    const host = document.getElementById('editor-host').getBoundingClientRect();
    const mark = reference?.getBoundingClientRect();
    const style = reference && getComputedStyle(reference);
    const toolbarBottom = toolbar.getBoundingClientRect().bottom;
    const available = Math.max(0, frame.bottom - toolbarBottom - 32);
    const searchHeight = search.getBoundingClientRect().height + parseFloat(getComputedStyle(search).marginTop);
    const size = Math.max(0, Math.min(parseFloat(style?.width) || 176, frame.width * 0.5, available - searchHeight));
    logo.style.width = `${size}px`; logo.style.height = `${size}px`;
    const blockHeight = home.getBoundingClientRect().height;
    const x = frame.x + frame.width / 2;
    const preferredY = mark?.height ? mark.y + mark.height / 2 : host.y + host.height / 2;
    const top = Math.max(toolbarBottom + 16, Math.min(preferredY - size / 2, frame.bottom - blockHeight - 16));
    home.style.left = `${x - frame.x}px`;
    home.style.top = `${top - frame.y}px`;

  }
  let pending = 0;
  /** At most once per frame, however many observers asked. */
  function bounds() {
    if (!pending) pending = requestAnimationFrame(() => { pending = 0; boundsNow(); });
  }
  function boundsNow() {
    if (!open) { hideRemote(); return; }
    if (!remote) alignHome();
    if (saving || reader.current() || !remote || document.hidden || document.body.classList.contains('has-recovery-gate') || document.querySelector('dialog[open]') || !root.checkVisibility()) { hideRemote(); return; }
    const r = viewport.getBoundingClientRect();
    place({ x: r.x, y: r.y, width: r.width, height: r.height });
  }
  button('⌂', () => { remote = false; reader.close(); readView.disabled = true; bookmark.refreshBookmark(); hideRemote(); home.hidden = false; bounds(); query.focus(); }).setAttribute('aria-label', 'Home');
  toolbar.append(address);
  const go = el('button', '', 'Go'); go.type = 'submit'; toolbar.append(go);
  let pageURL = '', pageTitle = '';
  const bookmark = bookmarkButton(() => remote && /^https?:\/\//i.test(pageURL) ? { path: pageURL, title: pageTitle || pageURL } : null, { onError: error => { notice.textContent = error.message; } });
  toolbar.append(bookmark);
  const shield = button('Ads blocked', () => api.browser.action('adblock').catch(e => { notice.textContent = e.message; }));
  shield.className = 'web-shield'; shield.disabled = true;
  const saveDialog = el('dialog', 'web-save-dialog');
  const saveForm = el('form');
  const heading = el('h2', '', 'Save to vault');
  const format = el('select'); format.setAttribute('aria-label', 'Save format');
  for (const [value, label] of [['pdf', 'Page as PDF'], ['markdown', 'Page as Markdown'], ['download', 'Download file or video']]) {
    const option = el('option', '', label); option.value = value; format.append(option);
  }
  const fileURL = el('input'); fileURL.type = 'url'; fileURL.placeholder = 'Direct file or video URL'; fileURL.setAttribute('aria-label', 'Direct file or video URL'); fileURL.hidden = true;
  format.addEventListener('change', () => { fileURL.hidden = format.value !== 'download'; fileURL.required = !fileURL.hidden; });
  const settings = el('div', 'web-save-settings');
  const choices = {};
  function choice(key, label, values, kinds) {
    const row = el('label', 'web-save-setting'); row.append(el('span', '', label));
    const select = el('select');
    for (const [value, text] of values) { const option = el('option', '', text); option.value = value; select.append(option); }
    row.append(select); settings.append(row); choices[key] = select;
    const update = () => { row.hidden = !kinds.includes(format.value); };
    format.addEventListener('change', update); update();
  }
  choice('paper', 'Paper size', [['A4', 'A4'], ['Letter', 'US Letter'], ['Legal', 'US Legal']], ['pdf']);
  choice('orientation', 'Orientation', [['portrait', 'Portrait'], ['landscape', 'Landscape']], ['pdf']);
  choice('margin', 'Margins', [['normal', 'Normal'], ['narrow', 'Narrow'], ['wide', 'Wide']], ['pdf']);
  choice('background', 'Backgrounds', [['true', 'Include'], ['false', 'Remove']], ['pdf']);
  choice('headings', 'Headings', [['atx', '# Heading'], ['setext', 'Underlined']], ['markdown']);
  choice('code', 'Code blocks', [['fenced', 'Fenced'], ['indented', 'Indented']], ['markdown']);
  choice('images', 'Images', [['true', 'Keep web links'], ['false', 'Remove']], ['markdown']);
  choice('source', 'Source URL', [['true', 'Include'], ['false', 'Remove']], ['markdown']);
  // Where it goes: the folder from Settings → Vaults → Saving when one is set, or chosen now.
  const saveTo = el('select', 'web-save-to'); saveTo.setAttribute('aria-label', 'Save to'); saveTo.hidden = true;
  const hint = el('p', '', 'Choose where to save in this vault.');
  format.addEventListener('change', () => { hint.textContent = format.value === 'download' ? 'Direct file or video links. Choose a vault folder next.' : 'Choose where to save in this vault.'; });
  const confirm = el('button', '', 'Choose folder and save'); confirm.type = 'submit';
  const cancel = el('button', '', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', () => saveDialog.close());
  saveForm.append(heading, format, fileURL, settings, saveTo, hint, confirm, cancel);
  saveTo.addEventListener('change', () => { hint.hidden = saveTo.value === 'default'; confirm.textContent = saveTo.value === 'default' ? 'Save' : 'Choose folder and save'; }); saveDialog.append(saveForm); root.append(saveDialog);
  const saveButton = button('Save', async () => {
    saving = true; hideRemote();
    const folder = (await api.prefs.get().catch(() => ({}))).webSaveFolder || '';
    saveTo.replaceChildren(); saveTo.hidden = !folder;
    if (folder) for (const [value, label] of [['default', `Save to ${folder}`], ['choose', 'Choose a folder…']]) { const o = el('option', '', label); o.value = value; saveTo.append(o); }
    saveTo.dispatchEvent(new Event('change'));
    saveDialog.showModal();
  }); saveButton.className = 'web-save-button';
  saveDialog.addEventListener('close', () => { saving = false; bounds(); });
  saveForm.addEventListener('submit', async e => {
    e.preventDefault(); confirm.disabled = true; cancel.disabled = true;
    try {
      const options = Object.fromEntries(Object.entries(choices).map(([key, select]) => [key, ['true', 'false'].includes(select.value) ? select.value === 'true' : select.value]));
      const saved = await api.browser.action(format.value, { ...options, url: fileURL.value, folder: saveTo.hidden ? 'choose' : saveTo.value });
      notice.textContent = saved ? `Saved to ${saved}` : '';
      saveDialog.close();
    } catch (error) { notice.textContent = error.message; saveDialog.close(); }
    finally { confirm.disabled = false; cancel.disabled = false; }
  });
  const readView = button('Reading view', () => { notice.textContent = ''; reader.toggle(pageURL); });
  readView.className = 'web-reader-toggle';
  readView.replaceChildren(icon('note'));
  readView.setAttribute('aria-pressed', 'false');
  readView.disabled = true;
  button('×', () => close()).setAttribute('aria-label', 'Close browser');
  root.prepend(toolbar, notice, home, viewport); center.append(root);
  async function navigate(value) {
    notice.textContent = '';
    reader.close();
    remote = true; home.hidden = true;
    bounds();
    try { await api.browser.go(value); }
    catch (e) { notice.textContent = `Could not open this page. ${e.message}`; }
  }
  toolbar.addEventListener('submit', e => { e.preventDefault(); navigate(address.value); });
  search.addEventListener('submit', e => { e.preventDefault(); address.value = query.value; navigate(query.value); });
  function close() {
    open = false; root.hidden = true; reader.close(); hideRemote();
    globe?.classList.remove('is-on'); globe?.setAttribute('aria-pressed', 'false');
    centreViews.sync();
    release?.(); release = null;
  }
  function show() {
    open = true; root.hidden = false;
    globe?.classList.add('is-on'); globe?.setAttribute('aria-pressed', 'true');
    centreViews.sync();
    release = keymap.pushEscape(() => { if (reader.current()) reader.close(); else close(); });
    shown = undefined; // main may have hidden it meanwhile (a lock, a dialog): place it afresh
    bounds(); (remote ? address : query).focus();
  }
  // The registry closes Goals and Curriculum when this opens, and this when they do. News shares its group: an
  // article opens beside the river (news.css splits the centre).
  centreViews.register({ id: 'browser', group: 'reading', button: globe, label: 'Web browser', open: show, close, isOpen: () => open });
  const toggle = () => centreViews.toggle('browser');
  api.browser.onToggle(toggle);
  // A page opened from elsewhere (a news item, a link) shows the page, not the home screen.
  let lastURL = '';
  api.browser.onState(state => { pageURL = state.url; pageTitle = state.title; bookmark.refreshBookmark();
    if (state.loading || state.url !== lastURL) reader.close();
    if (state.url !== lastURL && /^https?:/.test(state.url) && !remote) { remote = true; home.hidden = true; bounds(); } lastURL = state.url; address.value = state.url; back.disabled = !state.back; forward.disabled = !state.forward;
    readView.disabled = !remote || state.loading || !/^https?:/.test(state.url);
    shield.disabled = !/^https?:/.test(state.url);
    shield.textContent = state.adblock?.enabled ? 'Ads blocked' : 'Ads allowed';
    shield.setAttribute('aria-pressed', String(Boolean(state.adblock?.enabled)));
    shield.title = `${state.adblock?.blocked || 0} requests blocked. Toggle ad blocking for this site.`; });
  const layout = new ResizeObserver(bounds);
  for (const part of [viewport, center, document.getElementById('editor-host')]) layout.observe(part);
  window.addEventListener('integra:content-blocked', close);
  const overlays = new MutationObserver(bounds);
  overlays.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
  new MutationObserver(bounds).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  window.addEventListener('resize', bounds);
  document.addEventListener('visibilitychange', bounds);
  return { toggle, close, isOpen: () => open, reader };
}
