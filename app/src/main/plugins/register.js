'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { PluginHost } = require('./host');

const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.wav': 'audio/wav' };

/** Wire the host to the window: three calls, one event channel, and the `integra-plugin:` protocol. */
function registerPlugins({ ipcMain, protocol, net, app, vault, getWindow, appRoot }) {
  const host = new PluginHost({
    dirs: [path.join(appRoot, 'plugins'), path.join(app.getPath('userData'), 'plugins')],
    dataDir: path.join(app.getPath('userData'), 'plugin-data'), stateFile: path.join(app.getPath('userData'), 'plugins.json'),
    vault: () => vault, notify: (id, event, payload) => getWindow()?.webContents.send('plugins:event', id, event, payload),
    log: (...a) => console.log(...a),
  }).scan();
  ipcMain.handle('plugins:list', () => ({ plugins: host.list(), renderers: host.renderers(), features: host.features() }));
  ipcMain.handle('plugins:setEnabled', async (_e, id, on) => { const r = await host.setEnabled(String(id), on === true); return { plugin: r, renderers: host.renderers(), features: host.features() }; });
  ipcMain.handle('plugins:invoke', (_e, id, channel, args) => host.invoke(String(id), String(channel), args));
  ipcMain.handle('plugins:rescan', () => { host.scan(); return { plugins: host.list(), renderers: host.renderers(), features: host.features() }; });
  if (protocol) protocol.handle('integra-plugin', (request) => {
    const url = new URL(request.url);
    const file = host.fileFor(url.hostname, decodeURIComponent(url.pathname).replace(/^\//, ''));
    if (!file) return new Response('Not found', { status: 404 });
    return net.fetch(require('node:url').pathToFileURL(file).href).then(r => new Response(r.body, { status: 200, headers: { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store', 'access-control-allow-origin': '*' } }));
  });
  host.start();
  app.once('before-quit', () => { host.stop(); });
  return host;
}
module.exports = { registerPlugins };
