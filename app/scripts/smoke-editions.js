'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: pause } = require('node:timers/promises');
const { writePrivateJson } = require('../src/main/collab/privateFile');
const { generateIdentity, signEnvelope } = require('../src/kernel/mesh/crypto');
const { createSeedHttpServer } = require('../src/kernel/mesh/commonsTransport');
const { pinDesktopSuite } = require('../src/main/desktopSuiteRelease');

const root = path.resolve(__dirname, '..');
const artifacts = process.env.INTEGRA_EDITION_ARTIFACTS;
const productivityButtons = ['Notes', 'Plans', 'Curriculum'];
const suiteScripts = ['communitySetup.js', 'goalsSetup.js', 'networkSetup.js'];

async function until(check, description) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await pause(100);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function smoke(edition) {
  const productivity = edition !== 'community';
  const community = edition !== 'productivity';
  const expectedScripts = [
    ...(community ? ['communitySetup.js', 'networkSetup.js'] : []),
    ...(productivity ? ['goalsSetup.js'] : []),
  ].sort();
  const appRoot = artifacts ? path.resolve(artifacts, edition) : root;
  if (artifacts) {
    const staged = JSON.parse(await fs.readFile(path.join(appRoot, 'package.json'), 'utf8'));
    for (const suite of ['productivity', 'community']) {
      assert.deepEqual(staged.integraSuitePins[suite], pinDesktopSuite(path.join(root, 'src', 'renderer'), suite));
    }
    for (const script of suiteScripts) {
      const filename = path.join(appRoot, 'src', 'renderer', 'js', script);
      if (expectedScripts.includes(script)) assert.ok((await fs.stat(filename)).isFile(), `${filename} is an entry file`);
      else await assert.rejects(fs.lstat(filename), { code: 'ENOENT' }, `${filename} is excluded from the artifact`);
    }
  }
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), `integra-${edition}-smoke-`));
  let child, socket, mirror;
  const errors = [];
  try {
    const vault = path.join(scratch, 'vault');
    const profile = path.join(scratch, 'profile');
    const catalogDir = path.join(profile, 'kernel-v2');
    const testModule = edition === 'productivity';
    const maintainers = testModule ? Array.from({ length: 3 }, () => generateIdentity()) : [];
    if (testModule) await writePrivateJson(path.join(catalogDir, 'commons-maintainers.json'), {
      keys: maintainers.map(({ publicKey }) => publicKey),
    });
    await fs.mkdir(vault);
    await fs.writeFile(path.join(vault, 'Welcome.md'), '# Edition smoke test\n');
    const server = net.createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    server.close();
    await once(server, 'close');

    child = spawn(require('electron'), ['.', '--vault', vault, '--open=Welcome.md', ...(artifacts ? [] : [`--edition=${edition}`]),
      `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--use-mock-keychain'],
      { cwd: appRoot, stdio: ['ignore', 'ignore', 'pipe'] });
    let launchError;
    child.on('error', error => { launchError = error; });
    child.stderr.on('data', bytes => {
      if (/\[renderer:error\]/.test(bytes.toString())) errors.push(bytes.toString().trim());
    });
    const target = await until(async () => {
      if (launchError) throw launchError;
      if (child.exitCode !== null) throw new Error(`Electron exited with code ${child.exitCode}`);
      const pages = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })
        .then(response => response.json()).catch(() => []);
      return pages.find(page => page.type === 'page' && page.url.endsWith('index.html'));
    }, `${edition} Electron window`);

    socket = new WebSocket(target.webSocketDebuggerUrl);
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
    const pending = new Map(), scripts = new Set();
    let sequence = 0;
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args);
      if (message.method === 'Debugger.scriptParsed') scripts.add(message.params.url.split('/').at(-1));
      pending.get(message.id)?.(message);
    });
    function command(method, params = {}) {
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`No response to ${method}`));
        }, 5000);
        pending.set(id, reply => {
          clearTimeout(timeout);
          pending.delete(id);
          if (reply.error) reject(new Error(reply.error.message));
          else resolve(reply.result);
        });
        socket.send(JSON.stringify({ id, method, params }));
      });
    }
    async function evaluate(expression) {
      const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
      return result.result.value;
    }
    await command('Runtime.enable');
    await command('Debugger.enable');
    await until(() => evaluate(`document.querySelector('.platform-hub')?.checkVisibility()
      && document.querySelector('.platform-commons-items')?.childElementCount > 0`), `${edition} Hub and Commons preview`);

    if (testModule) {
      const moduleId = 'smoke.bulletin';
      let approvals = null;
      mirror = createSeedHttpServer({ seedPeer: { id: 'approval-smoke-mirror' }, readApprovals: async () => approvals });
      mirror.listen(0, '127.0.0.1');
      await once(mirror, 'listening');
      const mirrorUrl = `http://127.0.0.1:${mirror.address().port}`;
      const advertise = (payload, count = 2) => {
        approvals = {
          attestations: maintainers.slice(0, count).map(({ publicKey, secretKey }) => signEnvelope(payload, secretKey, publicKey)),
        };
      };
      const { recordId, manifestHash, snapshot } = await exerciseModule(evaluate, moduleId, mirrorUrl, advertise);
      await command('Page.reload');
      await until(() => evaluate(`(() => {
        const button = document.querySelector('[aria-label="Enable Smoke Bulletin"]');
        if (!button?.checkVisibility()) return false;
        button.click();
        return true;
      })()`), 'disabled state after reload');
      await until(() => evaluate("!!document.querySelector('[aria-label=\"Disable Smoke Bulletin\"]')"), 're-enabled module');
      const read = `window.integra.modules.read('${moduleId}', '${recordId}')`;
      assert.deepEqual(await evaluate(read), { title: 'Fixture record' });
      const files = await fs.readdir(vault);
      const filename = files.find(file => file.endsWith(`${recordId}.md`));
      assert.ok(filename, 'created record is in the vault');
      const retained = await fs.readFile(path.join(vault, filename), 'utf8');
      advertise(approvalSnapshot(2, [], [manifestHash]));
      await evaluate("document.querySelector('.platform-commons-browse').click()");
      await syncMirrors(evaluate);
      assert.match(await evaluate(`${read}.then(() => '', error => error.message)`), /revoked/i);
      const modules = await evaluate('window.integra.modules.list()');
      assert.equal(modules.find(module => module.id === moduleId)?.revoked, true);
      advertise(snapshot);
      const replay = await evaluate('window.integra.kernel.commons.syncSeeds()');
      assert.match(replay.approvalErrors[0]?.error || '', /rollback/i);
      assert.match(await evaluate(`${read}.then(() => '', error => error.message)`), /revoked/i);
      assert.equal(await fs.readFile(path.join(vault, filename), 'utf8'), retained);
      await evaluate("document.querySelector('.platform-commons-catalog .net-page-head button').click()");
    }

    const buttons = await evaluate(`[...document.querySelectorAll('.platform-hub button')]
      .filter(button => button.checkVisibility()).map(button => button.textContent)`);
    assert.deepEqual(buttons.filter(label => productivityButtons.includes(label)), productivity ? productivityButtons : [], `${edition} productivity entries`);
    assert.equal(buttons.includes('Explore networks'), community, `${edition} community entry`);
    assert.ok(buttons.includes('Browse Commons'), `${edition} Commons entry`);

    assert.deepEqual(suiteScripts.filter(script => scripts.has(script)), expectedScripts, `${edition} loaded suite scripts`);
    await evaluate("document.querySelector('.platform-commons-browse').click()");
    await until(() => evaluate("document.querySelector('.platform-commons-catalog .net-commons')?.checkVisibility()"), `${edition} Commons catalog`);
    await evaluate("document.querySelector('.platform-commons-catalog .net-page-head button').click()");
    if (community) {
      await evaluate("document.querySelector('.platform-hub-networks').click()");
      await until(() => evaluate("document.querySelector('#network-compact')?.checkVisibility()"), `${edition} network view`);
    } else {
      await evaluate("document.querySelector('.platform-hub-items button').click()");
      await until(() => evaluate("document.querySelector('#editor-host')?.checkVisibility()"), `${edition} Notes workspace`);
    }
    assert.deepEqual(errors, [], `${edition} renderer errors`);
    console.log(`${edition} edition ${artifacts ? 'artifact' : 'source'} Hub smoke passed`);
  } finally {
    if (mirror?.listening) await new Promise(resolve => {
      mirror.close(resolve);
      mirror.closeAllConnections();
    });
    socket?.close();
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit', { signal: AbortSignal.timeout(5000) });
      child.kill();
      await exited;
    }
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}

function approvalSnapshot(version, approved, revoked) {
  return { type: 'integra.commons.approval.v1', version, expiresAt: Date.now() + 60_000, approved, revoked };
}

async function syncMirrors(evaluate) {
  const sync = "[...document.querySelectorAll('.net-commons .net-actions button')].find(b => b.textContent === 'Sync mirrors')";
  await evaluate(`(${sync}).click()`);
  await until(() => evaluate(`!(${sync}).disabled`), 'Commons mirror sync');
}

async function exerciseModule(evaluate, id, mirrorUrl, advertise) {
  const manifest = { format: 'integra.module.preview/1', id, name: 'Smoke Bulletin', record: { kind: 'request', fields: ['title'] } };
  const { manifestHash } = await evaluate(`window.integra.kernel.network.publish({
    kind: 'module', title: 'Smoke Bulletin', files: {'module.json': ${JSON.stringify(JSON.stringify(manifest))}},
    publishToCommons: true, mountInGraph: false
  })`);
  const attached = await evaluate(`window.integra.kernel.commons.addSeed(${JSON.stringify(mirrorUrl)})`);
  assert.equal(attached.online, true, 'loopback mirror is reachable');
  const snapshot = approvalSnapshot(1, [manifestHash], []);
  advertise(snapshot, 1);
  const incomplete = await evaluate('window.integra.kernel.commons.syncSeeds()');
  assert.match(incomplete.approvalErrors[0]?.error || '', /two maintainer signatures/i);
  const rejected = await evaluate(`window.integra.kernel.commons.install(${JSON.stringify(manifestHash)})
    .then(() => '', error => error.message)`);
  assert.match(rejected, /needs current Commons maintainer approval/i);
  assert.deepEqual(await evaluate('window.integra.modules.list()'), []);
  advertise(snapshot);
  await evaluate("document.querySelector('.platform-commons-browse').click()");
  await syncMirrors(evaluate);
  const install = "[...document.querySelectorAll('.net-commons-actions button')].find(b => b.textContent === 'Install module')";
  await until(() => evaluate(`!!(${install})`), 'signed module listing');
  await evaluate(`(${install}).click()`);
  await until(() => evaluate("window.integra.modules.list().then(list => list.length === 1)"), 'installed module');
  await evaluate("document.querySelector('.platform-commons-catalog .net-page-head button').click()");
  await until(() => evaluate("!!document.querySelector('[aria-label=\"Disable Smoke Bulletin\"]')"), 'installed module on Hub');
  await evaluate("[...document.querySelectorAll('.platform-installed-modules button')].find(b => b.textContent === 'Smoke Bulletin').click()");
  await evaluate(`(() => {
    const form = document.querySelector('form[aria-label="Create record"]');
    form.querySelector('textarea').value = 'Fixture record';
    form.requestSubmit();
  })()`);
  const field = `document.querySelector('form[aria-label="Read record"] input').value`;
  const recordId = await until(() => evaluate(field), 'created module record');
  assert.deepEqual(await evaluate(`window.integra.modules.read('${id}', '${recordId}')`), { title: 'Fixture record' });
  await evaluate("[...document.querySelectorAll('.platform-installed-modules button')].find(b => b.textContent === 'Back to installed modules').click()");
  await until(() => evaluate("!!document.querySelector('[aria-label=\"Disable Smoke Bulletin\"]')"), 'module list');
  await evaluate("document.querySelector('[aria-label=\"Disable Smoke Bulletin\"]').click()");
  await until(() => evaluate("!!document.querySelector('[aria-label=\"Enable Smoke Bulletin\"]')"), 'disabled module');
  assert.equal(await evaluate(`window.integra.modules.read('${id}', '${recordId}').then(() => false, () => true)`), true);
  return { recordId, manifestHash, snapshot };
}

(async () => {
  for (const edition of ['full', 'productivity', 'community']) await smoke(edition);
})().catch(error => { console.error(error); process.exitCode = 1; });
