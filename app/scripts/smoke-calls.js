'use strict';
// Run with Electron. Uses synthetic camera/microphone; never captures the user's devices.
const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { installIpcSecurity } = require('../src/main/ipcSecurity');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-call-smoke-'));
app.setPath('userData', scratch);
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
installIpcSecurity(ipcMain, BrowserWindow);
let win, media = { audio: 0, camera: 0, screen: 0 }, errors = [];
const me = 'a'.repeat(64), remote = 'b'.repeat(64);
ipcMain.handle('calls:context', () => ({ name: 'Design group', palette: 'press' }));
ipcMain.handle('calls:join', () => {
  win.webContents.send('calls:status', { id: me, participants: [{ id: me, alias: 'You', capacity: 1000000 }, { id: remote, alias: 'Synthetic peer', capacity: 1000000, screen: true }],
    capacity: 1000000, limit: 1250000, samples: 1, sent: 0, forwarded: 0, received: 0, dropped: 0, ready: true }); return {};
});
ipcMain.handle('calls:publish', (_event, kind, data) => { media[kind]++; win.webContents.send('calls:media', { source: remote, kind, data }); return true; });
for (const channel of ['watch', 'leave', 'consumed', 'screen', 'selectSource']) ipcMain.handle(`calls:${channel}`, () => true);
ipcMain.handle('calls:sources', () => [{ id: 'synthetic', name: 'Synthetic screen' }]);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
app.whenReady().then(async () => {
  try {
    session.defaultSession.setPermissionCheckHandler((_contents, permission) => permission === 'media');
    session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === 'media'));
    win = new BrowserWindow({ show: false, width: 1000, height: 760, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(__dirname, '../src/main/callPreload.js') } });
    win.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message); });
    await win.loadFile(path.join(__dirname, '../src/renderer/call.html'));
    await delay(200);
    const lobby = await win.webContents.executeJavaScript("({ name: document.getElementById('room-name').textContent, settings: document.querySelector('.call-settings').open, details: document.querySelector('.call-details').open, font: getComputedStyle(document.body).fontFamily, labelled: /experimental/i.test(document.body.textContent + document.title) })");
    if (lobby.labelled || lobby.name !== 'Design group' || lobby.settings || lobby.details || !lobby.font.includes('Lora')) throw new Error(JSON.stringify(lobby));
    fs.mkdirSync(path.join(__dirname, '../node_modules/.cache'), { recursive: true });
    fs.writeFileSync(path.join(__dirname, '../node_modules/.cache/call-lobby.png'), (await win.webContents.capturePage()).toPNG());
    await win.webContents.executeJavaScript(`navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement('canvas'); canvas.width = 960; canvas.height = 540;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#0088ff'; ctx.fillRect(0, 0, 960, 540);
      return canvas.captureStream(5);
    }; window.audioProbe = []; const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async c => { window.audioProbe.push(['request', c]); const s = await gum(c); window.audioProbe.push(['granted', c]); return s; };
      const resume = AudioContext.prototype.resume; AudioContext.prototype.resume = async function() { window.audioProbe.push(['resume', this.state]); const r = await resume.call(this); window.audioProbe.push(['resumed', this.state]); return r; }; true;`);
    await win.webContents.executeJavaScript("document.getElementById('join').click()", true); await delay(500);
    await win.webContents.executeJavaScript("document.getElementById('camera').click(); document.getElementById('mic').click()", true);
    await win.webContents.executeJavaScript("document.getElementById('screen').click()", true); await delay(200);
    await win.webContents.executeJavaScript("document.getElementById('share').click()", true);
    await delay(8000);
    const result = await win.webContents.executeJavaScript(`({ problem: document.getElementById('problem').textContent,
      controlsVisible: document.getElementById('leave').getBoundingClientRect().bottom <= innerHeight, previewVisible: !document.getElementById('self-preview').hidden,
      probe: window.audioProbe, joined: !document.getElementById('meeting').hidden, camera: document.getElementById('camera').getAttribute('aria-pressed'),
      microphone: document.getElementById('mic').getAttribute('aria-pressed'),
      decodedPixel: [...document.querySelector('#tiles canvas').getContext('2d').getImageData(80,80,1,1).data],
      screenPixel: [...document.getElementById('screen-canvas').getContext('2d').getImageData(80,80,1,1).data],
      vaultAccess: typeof window.integra, tracks: document.getElementById('preview').srcObject?.getTracks().length })`);
    if (!result.controlsVisible || !result.previewVisible || !result.joined || result.camera !== 'true' || result.microphone !== 'true' || media.camera < 10 || media.audio < 10 ||
        !result.decodedPixel[3] || !result.screenPixel[3] || media.screen < 10 || result.vaultAccess !== 'undefined' || result.problem || errors.length) throw new Error(JSON.stringify({ result, media, errors }));
    const image = await win.webContents.capturePage(); fs.mkdirSync(path.join(__dirname, '../node_modules/.cache'), { recursive: true });
    fs.writeFileSync(path.join(__dirname, '../node_modules/.cache/call-smoke.png'), image.toPNG());
    await win.webContents.executeJavaScript("document.getElementById('leave').click()", true); await delay(200);
    const stopped = await win.webContents.executeJavaScript("document.getElementById('preview').srcObject === null && document.getElementById('meeting').hidden");
    if (!stopped) throw new Error('Call capture did not stop on leave');
    console.log(JSON.stringify({ ...result, media, stopped })); app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
});
app.on('will-quit', () => fs.rmSync(scratch, { recursive: true, force: true }));
setTimeout(() => { console.error('Call smoke timed out'); app.exit(1); }, 20000).unref();
