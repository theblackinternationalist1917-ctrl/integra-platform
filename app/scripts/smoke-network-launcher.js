'use strict';
// Production launcher UI, isolated profile, and two loopback-only networks. No vault is opened.
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..'), pause = ms => new Promise(r => setTimeout(r, ms));
async function main() {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-network-launcher-'));
  const testnet = await require('hyperdht/testnet')(3, { host: '127.0.0.1' });
  const { CollabService } = require('../src/main/collab/service');
  const { Networks } = require('../src/main/networks/service');
  const protection = { encrypt: async s => Buffer.from(s).toString('base64'), decrypt: async s => Buffer.from(s, 'base64').toString() };
  const service = new CollabService({ dataDir: path.join(scratch, 'host', 'collab'), protection, trash: p => fs.rm(p), network: { bootstrap: testnet.bootstrap, host: '127.0.0.1' }, sweepMs: 500 });
  const ready = service.start(), networks = new Networks({ service, ready, dataDir: path.join(scratch, 'host', 'networks') });
  const invitations = [];
  const legacyRoot = path.join(scratch, 'Existing shared vault'); await fs.mkdir(legacyRoot); await fs.writeFile(path.join(legacyRoot, 'Welcome.md'), '# Existing shared notes');
  const legacy = await service.createShared({ root: legacyRoot, name: 'Research network', alias: 'Host' });
  invitations.push({ id: legacy.id, name: 'Research network', invite: legacy.invite });
  const reading = await networks.create({ name: 'Reading network', about: 'Shared work', alias: 'Host' });
  invitations.push({ id: reading, name: 'Reading network', invite: await networks.invite(reading) });
  const archiveRoot = path.join(scratch, 'Archive workspace'); await fs.mkdir(archiveRoot);
  const archive = await service.createShared({ root: archiveRoot, name: 'Archive workspace', alias: 'Host' });
  invitations.push({ id: archive.id, name: 'Archive workspace', invite: archive.invite });
  const server = net.createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r)); const port = server.address().port; await new Promise(r => server.close(r));
  const child = spawn(require('electron'), ['.', '--use-mock-keychain', `--user-data-dir=${path.join(scratch, 'profile')}`, `--remote-debugging-port=${port}`],
    { cwd: root, detached: true, env: { ...process.env, INTEGRA_DHT_BOOTSTRAP: testnet.bootstrap.map(n => `${n.host}:${n.port}`).join(','), INTEGRA_DHT_HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '', sequence = 0; const sockets = [];
  child.stdout.on('data', b => { log += b; }); child.stderr.on('data', b => { log += b; });
  const targets = async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter(t => t.type === 'page');
  async function connect(suffix) {
    let target;
    for (let n = 0; n < 180; n++) { try { target = (await targets()).find(t => t.url.endsWith(suffix)); } catch {} if (target) break; await pause(100); }
    assert.ok(target, `${suffix} opens`);
    const socket = new WebSocket(target.webSocketDebuggerUrl), requests = new Map(); sockets.push(socket);
    await new Promise(r => socket.addEventListener('open', r, { once: true }));
    socket.addEventListener('message', event => { const value = JSON.parse(event.data), p = requests.get(value.id); if (!p) return; requests.delete(value.id); value.error ? p.reject(new Error(value.error.message)) : p.resolve(value.result); });
    const command = (method, params) => new Promise((resolve, reject) => { const id = ++sequence; requests.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
    const evaluate = async expression => { const result = await command('Runtime.evaluate', { expression: `(async()=>(${expression}))()`, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || JSON.stringify(result.exceptionDetails)); return result.result?.value; };
    const until = async expression => { const start = Date.now(); while (Date.now() - start < 25000) { if (await evaluate(expression)) return; await pause(80); } throw new Error(`Timed out: ${expression}`); };
    return { evaluate, until, command };
  }
  try {
    const launch = await connect('launch.html');
    await launch.until(`!!window.launcher && !!document.body?.dataset.view`);
    await launch.until(`document.body.dataset.view==='home' || document.getElementById('keys-title').textContent==='Protect your vaults'`);
    if (await launch.evaluate(`document.body.dataset.view==='keys'`)) {
      await launch.evaluate(`document.getElementById('keys-form').requestSubmit()`);
      await launch.until(`!!document.querySelector('#keys-key .is-asked')`);
      await launch.evaluate(`(()=>{document.getElementById('keys-quiz').value=document.querySelector('#keys-key .is-asked').textContent;document.getElementById('keys-form').requestSubmit()})()`);
    }
    await launch.until(`document.body.dataset.view==='home'`);
    assert.equal(await launch.evaluate(`!!document.getElementById('join') || !!document.getElementById('join-page')`), false, 'there is no standalone shared-vault join flow');
    await launch.evaluate(`document.getElementById('networks').click()`);
    await launch.until(`document.body.dataset.view==='networks' && !document.getElementById('launcher-networks-empty').hidden`);
    await launch.evaluate(`document.getElementById('launcher-networks-create').click()`);
    const emptyNetwork = await connect('networks.html');
    await emptyNetwork.until(`[...document.querySelectorAll('button')].some(b=>b.textContent==='Create a network')`);
    const entry = invitations[0];
    await launch.evaluate(`(()=>{document.getElementById('launcher-network-invite').value=${JSON.stringify(entry.invite)};document.getElementById('launcher-network-alias').value='Member';document.getElementById('launcher-network-join').requestSubmit()})()`);
    await launch.until(`!![...document.querySelectorAll('.launcher-network-text strong')].find(n=>n.textContent==='Default network')`);
    await launch.until(`!document.querySelector('#launcher-network-join button').disabled`);
    await launch.evaluate(`(()=>{document.activeElement?.blur();document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'I',shiftKey:true,bubbles:true}))})()`);
    await launch.until(`document.body.dataset.view==='networks'`);
    const page = await connect('networks.html');
    await page.until(`document.querySelector('[data-net="breadcrumb"]')?.textContent==='Default network / Research network'`);
    await page.evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='Join a network').click()`);
    await page.until(`!!document.querySelector('.net-dialog')`);
    await page.evaluate(`(()=>{const form=document.querySelector('.net-dialog form');form.querySelector('textarea').value='invalid-code';form.querySelector('input').value='Member';form.requestSubmit()})()`);
    await page.until(`!!document.querySelector('.net-dialog .net-error').textContent`);
    assert.equal(await page.evaluate(`(await integra.networks.list()).networks.length`), 1, 'invalid code does not join a network');
    await page.evaluate(`(()=>{const form=document.querySelector('.net-dialog form');form.querySelector('textarea').value=${JSON.stringify(invitations[1].invite)};form.requestSubmit()})()`);
    await page.until(`!document.querySelector('.net-dialog')`);
    await launch.evaluate(`(()=>{document.getElementById('launcher-networks-back').click();document.getElementById('networks').click()})()`);
    await launch.until(`document.querySelectorAll('.launcher-network-leave').length===1`);
    assert.equal(await launch.evaluate(`(await launcher.list()).vaults.length`), 0);
    await page.until(`document.querySelector('[data-net="breadcrumb"]')?.textContent==='Reading network'`);
    await launch.evaluate(`(()=>{document.getElementById('launcher-network-invite').value=${JSON.stringify(invitations[2].invite)};document.getElementById('launcher-network-join').requestSubmit()})()`);
    await launch.until(`document.querySelector('.launcher-network-text small')?.textContent==='2 legacy workspaces'`);
    assert.equal(await launch.evaluate(`document.querySelectorAll('.launcher-network-row').length`), 2);
    assert.equal(await launch.evaluate(`document.querySelectorAll('.launcher-network-arrow').length`), 0, 'network rows have no decorative arrows');
    await launch.until(`!document.querySelector('#launcher-network-join button').disabled`);
    await launch.evaluate(`document.querySelector('button[aria-label="Open Default network"]').click()`);
    await page.until(`document.querySelector('[data-net="breadcrumb"]').textContent==='Default network' && document.querySelectorAll('.net-resource').length===2`);
    await page.evaluate(`(()=>{const card=[...document.querySelectorAll('.net-resource')].find(c=>c.querySelector('h2')?.textContent==='Research network');[...card.querySelectorAll('button')].find(b=>b.textContent==='Resources & tools').click()})()`);
    await page.until(`document.querySelector('[data-net="breadcrumb"]').textContent==='Default network / Research network'`);
    const pages = await targets(); assert.equal(pages.some(p => p.url.endsWith('index.html')), false, 'network selection does not open a vault window');
    await launch.command('Page.bringToFront', {});
    await launch.until(`Number(getComputedStyle(document.getElementById('networks-page')).opacity) > 0.99`);
    const shot = await launch.command('Page.captureScreenshot', { format: 'png' }); const file = path.join(root, 'build', 'network-launcher-smoke.png'); await fs.writeFile(file, Buffer.from(shot.data, 'base64'));
    await page.evaluate(`integra.networks.openWorkspace(${JSON.stringify(legacy.id)})`);
    const main = await connect('index.html'); await main.until(`!!document.querySelector('.cm-content')`);
    assert.ok((await main.evaluate(`(await integra.vault.recent()).last`)).includes('networks'), 'the network workspace opens only on explicit request');
    assert.equal(log.split('\n').some(l => /\[launcher:error\]|\[networks:error\]/.test(l)), false, log);
    console.log('Grouped Networks smoke passed: no row arrows, one default network for two legacy workspaces, a separate native network, scoped tools, code admission, and explicit notes opening.'); console.log(file);
  } catch (e) { console.error(log.slice(-2500)); throw e; }
  finally { for (const s of sockets) s.close(); try { process.kill(-child.pid, 'SIGKILL'); } catch {} if (child.exitCode === null && child.signalCode === null) await new Promise(r => child.once('close', r)); await service.close(); await testnet.destroy(); await fs.rm(scratch, { recursive: true, force: true }); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
