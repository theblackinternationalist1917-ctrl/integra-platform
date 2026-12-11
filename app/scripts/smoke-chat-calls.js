'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const cache = path.join(__dirname, '../node_modules/.cache');
const resource = p => pathToFileURL(path.join(__dirname, '../src/renderer', p)).href;
app.whenReady().then(async () => {
  try {
    fs.mkdirSync(cache, { recursive: true });
    const fixture = path.join(cache, 'chat-call-fixture.html');
    const importMap = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8').match(/<script type="importmap">[\s\S]*?<\/script>/)[0];
    fs.writeFileSync(fixture, `<!doctype html><html><head><base href="${resource('index.html')}">${importMap}<title>Chat preview</title>${['tokens', 'shell', 'activity', 'chat', 'chatMarkdown'].map(n => `<link rel="stylesheet" href="${resource(`css/${n}.css`)}">`).join('')}<style>body{margin:0;background:var(--bg);color:var(--text);font-family:var(--font-ui)}.body-row{height:100vh}.activity{width:100%;height:100%;display:flex;flex-direction:column}.activity-body{flex:1}#view-chat{display:none}</style></head><body><button id="view-chat"></button><div class="body-row is-assistant-wide"><section class="activity"><div class="activity-body"></div></section></div></body></html>`);
    const win = new BrowserWindow({ show: false, width: 1000, height: 700, webPreferences: { sandbox: true, contextIsolation: true } });
    await win.loadFile(fixture);
    await win.webContents.executeJavaScript(`(async () => {
      const { chatSetup } = await import(${JSON.stringify(resource('js/chatView.js'))});
      const channel = 'a'.repeat(32);
      const chat = { vault: 'fixture-vault', channel, channels: [{ id: '', name: 'Everyone' }, { id: channel, name: 'Design group' }], messages: [], faces: {}, canManage: false };
      window.openedCall = null;
      const api = { calls: { open: async options => { window.openedCall = options; } }, collab: { chat: async () => chat, onChat: () => () => {} } };
      const pages = { page: 'chat', register(_id, spec) { window.chatPreview = spec.make(); document.querySelector('.activity-body').append(window.chatPreview.el); } };
      chatSetup({ api, pages, collab: { shared: true, state: { vault: { connected: 3 } } } });
      await window.chatPreview.refresh();
    })()`);
    await win.webContents.executeJavaScript('document.fonts.ready');
    const result = await win.webContents.executeJavaScript(`(() => {
      const button = document.querySelector('.ct-call');
      const expanded = getComputedStyle(button).display !== 'none'; button.click();
      document.querySelector('.body-row').classList.remove('is-assistant-wide');
      const collapsed = getComputedStyle(button).display === 'none';
      document.querySelector('.body-row').classList.add('is-assistant-wide');
      return { expanded, collapsed, options: window.openedCall };
    })()`);
    if (!result.expanded || !result.collapsed || result.options?.channel !== 'a'.repeat(32) || result.options?.vault !== 'fixture-vault') throw new Error(JSON.stringify(result));
    fs.writeFileSync(path.join(cache, 'chat-call-entry.png'), (await win.webContents.capturePage()).toPNG());
    console.log(JSON.stringify(result)); fs.unlinkSync(fixture); win.destroy(); app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
});
