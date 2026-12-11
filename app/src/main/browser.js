'use strict';

function destination(input) {
  const value = String(input || '').trim();
  if (!value || value.length > 8192) throw new Error('Enter a search or web address');
  let url;
  try { url = new URL(/^[\w.-]+\.[a-z]{2,}([/:?#]|$)/i.test(value) ? `https://${value}` : value); }
  catch { return `https://duckduckgo.com/?q=${encodeURIComponent(value)}`; }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP and HTTPS pages can be opened');
  if (url.username || url.password) throw new Error('Use the website sign-in page');
  return url.href;
}

const readingBlocks = `(() => {
  const article = document.querySelector('main article, article') || document.querySelector('main, [role="main"]') || document.body;
  const clean = value => (value || '').replace(/\\s+/g, ' ').trim();
  const blocks = [];
  let length = 0;
  for (const node of article.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,figure,img[alt],table')) {
    if (node.closest('nav,aside,footer,form,[hidden],[aria-hidden="true"]') || !node.checkVisibility()) continue;
    if (node.parentElement?.closest('figure,table')) continue;
    if (node.matches('li,blockquote') && node.querySelector('p,li,blockquote')) continue;
    if (node.matches('table')) {
      const rows = Array.from(node.rows).filter(row => row.checkVisibility()).map(row => Array.from(row.cells, cell => ({
        text: clean(cell.innerText), header: cell.localName === 'th', colSpan: cell.colSpan, rowSpan: cell.rowSpan, scope: cell.scope,
      })));
      const caption = clean(node.caption?.innerText);
      length += caption.length + rows.reduce((size, row) => size + row.reduce((total, cell) => total + cell.text.length + 1, 0), 0);
      if (length > 250000 || blocks.length >= 3000) throw new Error('Page is too long for Reading view');
      if (rows.length) blocks.push({ tag: 'table', text: caption, rows });
      continue;
    }
    const text = node.matches('figure') ? clean(node.querySelector('figcaption')?.innerText) || clean(node.querySelector('img[alt]')?.alt)
      : node.matches('img') ? clean(node.alt) : clean(node.innerText);
    if (!text) continue;
    length += text.length;
    if (length > 250000 || blocks.length >= 3000) throw new Error('Page is too long for Reading view');
    blocks.push({ tag: node.localName, text });
  }
  return blocks;
})()`;

function registerBrowser(getWindow, vault, { saveFolder = async () => '', onClip = null } = {}) {
  const { app, ipcMain, WebContentsView, session } = require('electron');
  let view, owner, blocker, notify;
  function ensure() {
    const win = getWindow();
    if (!win || win.isDestroyed()) throw new Error('No window');
    if (view && owner === win) return view;
    const isolated = session.fromPartition('persist:integra-browser');
    isolated.setPermissionRequestHandler((_w, _p, callback) => callback(false));
    isolated.setPermissionCheckHandler(() => false);

    view = new WebContentsView({ webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } });
    owner = win;
    win.contentView.addChildView(view);
    view.setVisible(false);
    const contents = view.webContents;
    const transfers = require('./browserSave').browserSave({ vault, getWindow, contents, session: isolated, saveFolder, onClip });
    view.saveToVault = transfers.save;
    blocker = require('./browserBlocker').browserBlocker({ session: isolated, getURL: () => contents.getURL(), settingsPath: require('node:path').join(app.getPath('userData'), 'browser-adblock.json') });
    contents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) blocker.reset(); });
    const state = () => { if (!win.isDestroyed()) win.webContents.send('browser:state', { url: contents.getURL(), title: contents.getTitle(), back: contents.navigationHistory.canGoBack(), forward: contents.navigationHistory.canGoForward(), loading: contents.isLoading(), adblock: blocker.state() }); };
    notify = state;
    for (const event of ['did-navigate', 'did-navigate-in-page', 'did-start-loading', 'did-stop-loading', 'page-title-updated']) contents.on(event, state);
    for (const event of ['will-navigate', 'will-redirect']) contents.on(event, (e, url) => { try { destination(url); } catch { e.preventDefault(); } });
    contents.setWindowOpenHandler(({ url }) => { try { contents.loadURL(destination(url)).catch(() => {}); } catch {} return { action: 'deny' }; });
    contents.on('will-attach-webview', e => e.preventDefault());
    contents.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && input.shift && !input.control && !input.meta && input.key.toLowerCase() === 'w') { e.preventDefault(); win.webContents.send('browser:toggle'); }
    });
    win.on('closed', () => { if (!contents.isDestroyed()) contents.close(); view = null; owner = null; });
    return view;
  }
  ipcMain.handle('browser:show', (_e, bounds) => {
    // Hiding a browser that was never opened must not create it (a whole renderer process).
    if (!bounds) { view?.setVisible(false); return; }
    const v = ensure();
    try{vault.assertReadable?.();}catch(e){v.setVisible(false);throw e;}
    const size = owner.getContentBounds();
    const rect = Object.fromEntries(['x', 'y', 'width', 'height'].map(k => [k, Math.round(bounds[k])]));
    if (Object.values(rect).some(n => !Number.isFinite(n) || n < 0) || rect.x + rect.width > size.width + 1 || rect.y + rect.height > size.height + 1) throw new Error('Invalid browser bounds');
    v.setBounds(rect); v.setVisible(rect.width > 0 && rect.height > 0);
  });
  ipcMain.handle('browser:go', async (_e, input) => { await ensure().webContents.loadURL(destination(input)); });
  ipcMain.handle('browser:action', async (_e, action, input) => {
    const c = ensure().webContents;
    if (action === 'reading') {
      vault.assertReadable?.();
      const url = c.getURL();
      if (!/^https?:/.test(url) || input !== url) throw new Error('Open a web page first');
      const blocks = await c.executeJavaScriptInIsolatedWorld(2001, [{ code: readingBlocks }]);
      vault.assertReadable?.();
      if (c.getURL() !== url) throw new Error('The page changed while opening Reading view');
      return blocks;
    }
    if (['pdf', 'markdown', 'download'].includes(action)) return ensure().saveToVault(action, input);
    if (action === 'back' && c.navigationHistory.canGoBack()) c.navigationHistory.goBack();
    else if (action === 'forward' && c.navigationHistory.canGoForward()) c.navigationHistory.goForward();
    else if (action === 'reload') c.reload();
    else if (action === 'stop') c.stop();
    else if (action === 'adblock') { blocker.toggle(); notify(); if (/^https?:/.test(c.getURL())) c.reload(); }
  });
}
module.exports = { registerBrowser, destination };
