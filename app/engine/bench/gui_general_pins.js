#!/usr/bin/env node
'use strict';
/*
 * Integra GUI's General Pins, live: two real app instances, a real (local) HyperDHT, the real UI.
 *
 *   node bench/gui_general_pins.js [--label <name>]
 *
 * Alice shares a throwaway vault (she is its creator, so an administrator); Claude joins from the
 * launcher with her invite, as an ordinary member. Before that, the Integra mark pins to her local
 * vault's General Pins, which sharing carries into the vault. Then, through the page: by default Claude
 * cannot pin with it; Alice lets all members pin in the Share panel; Claude pins a note and both
 * trees show it under "General Pins" (a dash where folders have their triangle), above Claude's
 * own pins under "Pinned"; only Alice can rename General Pins; Claude cannot unpin; Alice can; Alice
 * then takes pinning back to administrators only.
 *
 * Throwaway vaults and profiles only, never the user's. The DHT is a testnet on 127.0.0.1. Keys use
 * Chromium's mock keychain. The invite is caught in Alice's main process, so the clipboard is untouched.
 */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { session, freePort, delay, GUI } = require('./gui_cdp');

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const LABEL = arg('--label') || new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const OUT = path.join(__dirname, 'results', `gui-general-pins-${LABEL}`);
const RED = 'rgb(200, 16, 46)';
const results = [];
function check(name, ok, detail = '') {
  results.push({ check: name, ok: Boolean(ok), detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function launch(name, { profile, vault = null, env }) {
  const [port, inspect] = [await freePort(), await freePort()];
  const args = ['.', ...(vault ? ['--vault', vault, '--open', 'Welcome.md'] : []), '--user-data-dir=' + profile, '--use-mock-keychain', '--remote-debugging-port=' + port, '--inspect=' + inspect];
  const child = spawn(path.join(GUI, 'node_modules/.bin/electron'), args, { cwd: GUI, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, ...env } });
  const app = { name, child, output: '', port };
  child.stdout.on('data', (d) => { app.output += d; }); child.stderr.on('data', (d) => { app.output += d; });
  let main;
  for (let n = 0; n < 150 && !main; n++) { await delay(100); try { main = (await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json())[0]; } catch { /* launching */ } }
  if (!main) throw new Error(`${name}: the app never appeared`);
  app.main = await session(main.webSocketDebuggerUrl);
  for (let n = 0; n < 100 && !(await app.main.js('Boolean(process.mainModule)').catch(() => false)); n++) await delay(100);
  await app.main.js(`(() => {
    const { dialog, clipboard } = process.mainModule.require('electron');
    globalThis.__answers = { response: 1 }; globalThis.__clip = '';
    dialog.showMessageBox = async () => ({ response: __answers.response });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: __answers.save });
    clipboard.writeText = (text) => { globalThis.__clip = text; };
    return true;
  })()`);
  app.answer = (more) => app.main.js(`Object.assign(globalThis.__answers, ${JSON.stringify(more)}), true`);
  app.attach = async (file) => {
    let page;
    for (let n = 0; n < 200 && !page; n++) { await delay(100); try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.endsWith('/' + file)); } catch { /* loading */ } }
    if (!page) throw new Error(`${name}: no ${file}`);
    app.page = await session(page.webSocketDebuggerUrl);
    await app.page.send('Page.enable');
  };
  app.js = (e) => app.page.js(e);
  app.until = async (expression, ms = 20000) => { for (let t = 0; t < ms; t += 100) { if (await app.js(expression).catch(() => false)) return true; await delay(100); } return false; };
  app.shot = async (file) => { await delay(400); const { data } = await app.page.send('Page.captureScreenshot', { format: 'png' }); await fsp.writeFile(path.join(OUT, `${file}.png`), Buffer.from(data, 'base64')); };
  app.quit = async () => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ } await Promise.race([new Promise((r) => child.once('exit', r)), delay(6000)]); try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } };
  app.errors = () => app.output.split('\n').filter((l) => /\[renderer:error\]|Uncaught/.test(l));
  return app;
}

// --- the mark and the tree, through the page --------------------------------------------------------

const MARK = "document.getElementById('general-pin')";
/**
 * :hover forced through the inspector (a synthetic pointer is unreliable while another window is
 * in front), then the mark's colour once its transition is done.
 */
async function hover(app, on = true) {
  await app.page.send('DOM.enable'); await app.page.send('CSS.enable');
  const { root } = await app.page.send('DOM.getDocument', { depth: 0 });
  const { nodeId } = await app.page.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#general-pin' });
  await app.page.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: on ? ['hover'] : [] });
  await delay(250);
  return app.js(`getComputedStyle(${MARK}).color`);
}
const click = (app) => app.js(`${MARK}.click(), true`);
/** The pinned part of the tree: labels as "#label", rules as "—", rows by path (general rows "*path"). */
const pinned = (app) => app.js(`[...document.querySelectorAll('.tree .pin-head, .tree .pin-end, .tree .row[data-pinned="true"]')].map((n) =>
  n.classList.contains('pin-head') ? '#' + n.textContent : n.classList.contains('pin-end') ? '—' : (n.dataset.general ? '*' : '') + n.dataset.path).join(' ')`);
const openNote = (app, p) => app.js(`(() => { const r = [...document.querySelectorAll('.tree .row:not([data-pinned])')].find((x) => x.dataset.path === ${JSON.stringify(p)}); r?.click(); return !!r; })()`);

async function run() {
  await fsp.mkdir(OUT, { recursive: true });
  const free = Number(/free percentage: (\d+)%/.exec(execFileSync('/usr/bin/memory_pressure', { encoding: 'utf8' }))?.[1] || 0);
  if (free < 15) { console.error(`Only ${free}% memory free; close some apps and run again.`); process.exit(2); }
  const createTestnet = require(path.join(GUI, 'node_modules/hyperdht/testnet'));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const env = { INTEGRA_DHT_BOOTSTRAP: testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(','), INTEGRA_DHT_HOST: '127.0.0.1' };
  const base = await fsp.mkdtemp(path.join(fs.realpathSync('/private/tmp'), 'integra-gpins-bench-'));
  const aRoot = path.join(base, 'Committee'), bRoot = path.join(base, 'Claude', 'Committee');
  await fsp.mkdir(aRoot, { recursive: true }); await fsp.mkdir(path.dirname(bRoot), { recursive: true });
  await fsp.writeFile(path.join(aRoot, 'Welcome.md'), '# Welcome\n\nThe committee\'s notes.\n');
  await fsp.writeFile(path.join(aRoot, 'Minutes.md'), '# Minutes\n\nNothing yet.\n');
  await fsp.mkdir(path.join(aRoot, 'Archive')); await fsp.writeFile(path.join(aRoot, 'Archive', 'Old.md'), '# Old\n');
  const apps = [];
  const stop = async () => { for (const app of apps) await app.quit(); await testnet.destroy(); await fsp.rm(base, { recursive: true, force: true }); };
  try {
    const alice = await launch('alice', { profile: path.join(base, 'alice-profile'), vault: aRoot, env });
    apps.push(alice);
    await alice.attach('index.html');
    await alice.until(`!!document.querySelector('#editor-host .cm-editor') && getComputedStyle(document.getElementById('statusbar')).display !== 'none'`);
    await alice.until(`!${MARK}.disabled`, 10000);
    // The windows open on the real screen: a real pointer resting where the mark appears is a real hover.
    const realHover = await alice.js(`${MARK}.matches(':hover')`);
    const rest = await alice.js(`getComputedStyle(${MARK}).color`), over = await hover(alice);
    check('in a local vault the mark is grey at rest and red under the pointer', (realHover || rest !== RED) && over === RED,
      `${rest} → ${over}${realHover ? ' (a real pointer was over the mark, so its resting colour could not be read)' : ''}`);
    await hover(alice, false);
    await click(alice);
    check('…and pins the note to the local vault’s General Pins', await alice.until(`${MARK}.classList.contains('is-pinned')`, 5000) && (await pinned(alice)) === '#General Pins *Welcome.md —', await pinned(alice));

    await alice.js("window.integra.collab.share('Alice')");
    check('sharing the vault carries its General Pins into the shared vault', await alice.until(`window.integra.pins.general().then((g) => g.shared && g.pins.some((p) => p.path === 'Welcome.md'))`, 30000)
      && (await pinned(alice)) === '#General Pins *Welcome.md —', await pinned(alice));
    await alice.js('window.integra.collab.invite()');
    const invite = await alice.main.js('globalThis.__clip');

    const claude = await launch('claude', { profile: path.join(base, 'claude-profile'), env });
    apps.push(claude);
    await claude.attach('launch.html');
    await claude.until("document.body.dataset.view === 'home'");
    await claude.answer({ save: bRoot });
    await claude.js("document.getElementById('join').click()");
    await claude.js(`(() => { const t = document.getElementById('join-invite'); t.value = ${JSON.stringify(invite)}; t.dispatchEvent(new Event('input')); return true; })()`);
    await claude.until("document.getElementById('join-preview').textContent.includes('Committee')");
    await claude.js("(() => { document.getElementById('join-alias').value = 'Claude'; document.getElementById('join-form').requestSubmit(); return true; })()");
    await claude.attach('index.html');
    await claude.until(`!!document.querySelector('.tree .row[data-path="Minutes.md"]')`, 30000);
    check('the member who joins sees it under General Pins', await claude.until(`!!document.querySelector('.tree .row[data-general="true"][data-path="Welcome.md"]')`, 30000), await pinned(claude));

    // --- only administrators rename it -------------------------------------------------------------
    const refusedName = await claude.js("window.integra.pins.nameGeneral('Mine now').then(() => 'renamed', (e) => e.message)");
    check('a member cannot rename General Pins', /rename/.test(refusedName), refusedName);
    await alice.js("window.integra.pins.nameGeneral('Committee board')");
    check('the creator renames it, for everyone', await claude.until(`document.querySelector('.tree .pin-head[data-general]')?.textContent === 'Committee board'`, 30000), await pinned(claude));
    await alice.js("window.integra.pins.nameGeneral('')");
    await click(alice);
    check('cleared, the name goes back to General Pins; the creator unpins, and it goes for both',
      await claude.until(`!document.querySelector('.tree .row[data-general]')`, 30000) && !(await pinned(alice)).includes('*'), `${await pinned(alice)} | ${await pinned(claude)}`);

    // --- Claude, a member, keeps a pin of their own ------------------------------------------------
    await openNote(claude, 'Minutes.md');
    await claude.until(`!${MARK}.disabled`, 30000);
    await claude.js("document.getElementById('pin-note').click()");
    check('alone, the member’s own pins keep their “Pinned” label', await claude.until(`document.querySelector('.tree .pin-head')?.textContent === 'Pinned'`, 5000), await pinned(claude));

    // --- by default only administrators pin for everyone ---------------------------------------------
    await openNote(claude, 'Welcome.md');
    await claude.until(`document.querySelector('.cm-content')?.textContent.includes('committee')`);
    await claude.until(`!${MARK}.disabled && ${MARK}.classList.contains('is-fixed')`, 30000);
    const memberHover = await hover(claude); await hover(claude, false);
    check('by default a member’s mark does not light up, and says why', memberHover !== RED && /administrator can pin/.test(await claude.js(`${MARK}.title`)), `${memberHover}; ${await claude.js(`${MARK}.title`)}`);
    await click(claude);
    await delay(800);
    check('…and clicking it pins nothing, with a message', !(await pinned(claude)).includes('*') && /administrator can pin/.test(await claude.js('document.body.innerText')), await pinned(claude));
    const refusedPin = await claude.js("window.integra.pins.setGeneral('Welcome.md', true).then(() => 'pinned', (e) => e.message)");
    check('…nor through main', /administrator can pin/.test(refusedPin), refusedPin);

    // --- Alice lets every member pin, in the Share panel ----------------------------------------------
    await alice.js("document.getElementById('share-button').click()");
    await alice.until("!!document.querySelector('.social-action[data-action=share]')");
    await alice.js("document.querySelector('.social-action[data-action=share]').click()");
    check('the Share panel offers administrators “Let all members pin”', await alice.until(`document.querySelector('.share-member-pins')?.textContent === 'Let all members pin'`, 10000));
    await alice.js("document.querySelector('.share-member-pins').click()");
    check('…which, confirmed, lets the member pin: their mark lights up under the pointer',
      await claude.until(`!${MARK}.classList.contains('is-fixed') && !${MARK}.disabled`, 30000) && (await hover(claude)) === RED);
    await hover(claude, false);
    await alice.js("document.getElementById('share-button').click()");

    // --- Claude pins Welcome for everyone --------------------------------------------------------------
    await click(claude);
    check('a member pins with the mark: it turns red', await claude.until(`${MARK}.classList.contains('is-pinned') && getComputedStyle(${MARK}).color === '${RED}'`, 10000));
    check('their tree: General Pins on top, then their own pins under “Pinned”, then the vault',
      await claude.until(`document.querySelector('.tree').children[0]?.textContent === 'General Pins'`, 5000)
      && (await pinned(claude)) === '#General Pins *Welcome.md #Pinned Minutes.md —', await pinned(claude));
    const lineUp = await claude.js(`(() => {
      const head = document.querySelector('.tree .pin-head[data-general]'), cs = getComputedStyle(head), before = getComputedStyle(head, '::before');
      // Centres, not left edges: an open folder's triangle is rotated, which widens its box but keeps its centre.
      const dash = head.getBoundingClientRect().left + parseFloat(cs.paddingLeft) + parseFloat(before.width) / 2;
      const box = document.querySelector('.tree .row[data-kind="dir"] .chev').getBoundingClientRect(), chev = (box.left + box.right) / 2;
      const range = document.createRange(); range.selectNodeContents(head);
      const label = [...range.getClientRects()].at(-1).left;
      const name = document.querySelector('.tree .row[data-kind="dir"] .name').getBoundingClientRect().left;
      return { content: before.content, dash: Math.round(dash - chev), label: Math.round(label - name) };
    })()`);
    check('“General Pins” has a dash where the folders have their triangle; the label lines up with the names',
      lineUp.content === '"–"' && Math.abs(lineUp.dash) <= 1 && Math.abs(lineUp.label) <= 1, JSON.stringify(lineUp));
    const t0 = Date.now();
    check('every member sees it under General Pins', await alice.until(`[...document.querySelectorAll('.tree .row[data-general="true"]')].some((r) => r.dataset.path === 'Welcome.md')`, 30000),
      `${Date.now() - t0} ms; ${await pinned(alice)}`);
    check('…with the mark red on their open copy of the note', await alice.until(`${MARK}.classList.contains('is-pinned')`, 5000));
    await alice.shot('alice-general-pins'); await claude.shot('claude-general-pins');

    // --- only an administrator unpins ----------------------------------------------------------------
    await claude.until(`${MARK}.classList.contains('is-fixed')`, 5000);
    await click(claude);
    await delay(800);
    check('the member cannot unpin it: it stays, and they are told why',
      await claude.js(`${MARK}.classList.contains('is-pinned') && /administrator can unpin/.test(document.body.innerText)`), await claude.js(`${MARK}.title`));
    const refused = await claude.js("window.integra.pins.setGeneral('Welcome.md', false).then(() => 'unpinned', (e) => e.message)");
    check('…nor through main', /administrator/.test(refused), refused);
    await click(alice);
    const t1 = Date.now();
    check('the creator unpins with the mark, for everyone',
      await alice.until(`!${MARK}.classList.contains('is-pinned') && !document.querySelector('.tree .row[data-general]')`, 5000)
      && await claude.until(`!document.querySelector('.tree .row[data-general]') && !${MARK}.classList.contains('is-pinned')`, 30000), `${Date.now() - t1} ms`);
    check('the member’s own pin is untouched', (await pinned(claude)) === '#Pinned Minutes.md —', await pinned(claude));

    // --- and back to administrators only -------------------------------------------------------------
    await alice.js("document.getElementById('share-button').click()");
    await alice.until("!!document.querySelector('.social-action[data-action=share]')");
    await alice.js("document.querySelector('.social-action[data-action=share]').click()");
    await alice.until(`document.querySelector('.share-member-pins')?.textContent === 'Only administrators pin'`, 10000);
    await alice.js("document.querySelector('.share-member-pins').click()");
    check('“Only administrators pin” takes it back from members', await claude.until(`${MARK}.classList.contains('is-fixed')`, 30000));
    check('no renderer errors', !alice.errors().length && !claude.errors().length, [...alice.errors(), ...claude.errors()].join(' | ').slice(0, 300));
  } catch (error) {
    check('the run finished', false, error.message);
  } finally {
    await fsp.writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
    await stop();
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed`);
    process.exit(failed ? 1 : 0);
  }
}

run().catch((error) => { console.error(error); process.exit(1); });
