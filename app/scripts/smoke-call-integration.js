'use strict';
// Exercise the real call window, permissions, IPC, worker and encrypted DHT transport.
// Chromium supplies fake camera/microphone. No desktop capture or real devices.
const { app, BrowserWindow, ipcMain } = require('electron');
const { Worker } = require('node:worker_threads');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const Y = require('yjs');
const groups = require('../src/main/collab/groups');
const { callScope } = require('../src/main/calls/scope');
const createTestnet = require('hyperdht/testnet');
const { registerCalls } = require('../src/main/callIpc');
const { installIpcSecurity } = require('../src/main/ipcSecurity');
const { fixture } = require('../test/callFixtures');
const keys = require('../src/main/collab/keys');
const { admitByAdmin } = require('../src/main/collab/admission');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-call-integration-'));
app.setPath('userData', scratch);
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let net, remote, calls;
app.whenReady().then(async () => {
  try {
    net = await createTestnet(10, { host: '127.0.0.1' });
    const f = fixture(), device = keys.newSigningPair();
    const shared = { id: f.vault, key: f.secret, epoch: 0, device, adminPublicKey: f.admin.publicKey,
      credential: admitByAdmin(f.vault, f.admin.secretKey, device.publicKey), roster: { removed: new Set(), tickets: new Set() } };
    shared.docs = { index: new Y.Doc() };
    shared.permissions = { isAdmin: () => true };
    shared.roster.entry = () => ({ creator: true });
    const channel = groups.saveGroup(shared.docs.index, { name: 'Design group', people: ['creator'], device,
      members: [{ device: device.publicKey.toString('hex'), creator: true }], isAdmin: () => true });
    const network = { bootstrap: net.bootstrap, host: '127.0.0.1' };
    const member = f.member(1), config = { ...member.config, secret: callScope(shared, channel).secret, network };
    config.topic = keys.derive(config.secret, 'integra/call/discovery/v1'); member.close();
    remote = new Worker(path.join(__dirname, '../src/main/calls/worker.js'), { workerData: config });
    let incoming = 0;
    remote.on('message', message => {
      if (message.type === 'status') remote.postMessage({ type: 'watch', ids: message.status.participants.filter(p => p.id !== message.status.id).map(p => p.id) });
      if (message.type === 'media') {
        incoming++; remote.postMessage({ type: 'consumed' });
        remote.postMessage({ type: 'publish', kind: message.kind, data: message.data, request: incoming });
      }
    });
    installIpcSecurity(ipcMain, BrowserWindow);
    let open;
    calls = registerCalls({ ipcMain: { handle(name, callback) { if (name === 'calls:open') open = callback; else ipcMain.handle(name, callback); } },
      current: async () => ({ id: shared.id, shared }), service: { network, live: () => shared, status: async () => ({ alias: 'Smoke participant' }) } });
    await open(null, { channel, vault: shared.id }); const win = BrowserWindow.getAllWindows()[0]; win.hide();
    await win.webContents.executeJavaScript("document.getElementById('join').click()", true);
    const end = Date.now() + 25000; let connected = false;
    while (Date.now() < end) {
      connected = await win.webContents.executeJavaScript("document.getElementById('count').textContent.includes('End-to-end encrypted')");
      if (connected) break; await wait(200);
    }
    if (!connected) throw new Error('Real call window failed to connect');
    await win.webContents.executeJavaScript("document.getElementById('camera').click(); document.getElementById('mic').click()", true);
    await wait(8000);
    const result = await win.webContents.executeJavaScript(`({ problem: document.getElementById('problem').textContent,
      camera: document.getElementById('camera').getAttribute('aria-pressed'), microphone: document.getElementById('mic').getAttribute('aria-pressed'),
      pixel: [...document.querySelector('#tiles canvas').getContext('2d').getImageData(80,80,1,1).data] })`);
    if (incoming < 10 || result.problem || result.camera !== 'true' || result.microphone !== 'true' || !result.pixel[3]) throw new Error(JSON.stringify({ incoming, result }));
    shared.roster.removed.add(config.cert.device); await wait(1200);
    const revoked = await win.webContents.executeJavaScript("document.getElementById('meeting').hidden && document.getElementById('preview').srcObject === null && document.getElementById('problem').textContent.includes('membership changed')");
    if (!revoked) throw new Error('Membership revocation did not stop the call');
    console.log(JSON.stringify({ connected, incoming, revoked, ...result }));
    calls.stop(); win.destroy(); await remote.terminate(); await net.destroy(); app.exit(0);
  } catch (error) { console.error(error); calls?.stop(); await remote?.terminate(); await net?.destroy(); app.exit(1); }
});
app.on('will-quit', () => fs.rmSync(scratch, { recursive: true, force: true }));
setTimeout(() => { console.error('Call integration smoke timed out'); app.exit(1); }, 45000).unref();
