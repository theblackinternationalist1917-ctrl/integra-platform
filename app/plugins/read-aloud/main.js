'use strict';
/*
 * Read aloud, main side: the natural voice. Kokoro runs in its own process (an Electron utility process,
 * so a crash or a heavy sentence never touches the editor), is started when a sentence is first wanted and
 * stopped again after it has been idle for a while: the model holds a few hundred MB of memory.
 */
const fs = require('node:fs');
const path = require('node:path');
const { download, installed } = require('./download');
const { VOICES, FILES, BASE, KITTEN } = require('./models');

/** The two voices: id → pinned files, the folder under the plugin's data, and the folder's size for the Settings text. */
const ENGINES = {
  natural: { dir: 'kokoro', files: FILES, base: BASE, voices: VOICES, megabytes: 326 },
  light: { dir: 'kitten', files: KITTEN.files, base: KITTEN.base, voices: KITTEN.voices, megabytes: 41 },
};
const engineOf = voice => (String(voice).startsWith('k:') ? 'light' : 'natural');

const IDLE_MS = 90_000, TIMEOUT_MS = 120_000;

function spawnWorker(script, env) {
  const { utilityProcess } = require('electron');
  const child = utilityProcess.fork(script, [], { env, stdio: 'ignore', serviceName: 'Integra read aloud' });
  return { send: m => child.postMessage(m), on: (fn) => { child.on('message', fn); child.on('exit', () => fn({ exit: true })); }, kill: () => child.kill() };
}

function activate(ctx, { spawn = spawnWorker, idleMs = IDLE_MS } = {}) {
  const runtime = path.join(ctx.root, 'runtime');
  const dirOf = name => path.join(ctx.dataDir, 'models', ENGINES[name].dir);
  const check = name => installed(dirOf(name), ENGINES[name].files);
  const hasRuntime = () => fs.existsSync(path.join(runtime, 'node_modules', 'onnxruntime-node')) && fs.existsSync(path.join(runtime, 'bin', 'worker.cjs'));
  let worker = null, ready = null, idle = null, sequence = 0, abort = null;
  const pending = new Map();

  const stopWorker = () => {
    clearTimeout(idle); idle = null;
    if (worker) { try { worker.kill(); } catch { /* already gone */ } }
    worker = null; ready = null;
    for (const [, p] of pending) p.reject(new Error('The voice stopped'));
    pending.clear();
  };
  const touch = () => { clearTimeout(idle); idle = setTimeout(stopWorker, idleMs); idle.unref?.(); };

  function start() {
    if (worker) return ready;
    if (!hasRuntime()) return Promise.reject(new Error('The natural voice is not part of this build'));
    ready = new Promise((resolve, reject) => {
      const w = spawn(path.join(runtime, 'bin', 'worker.cjs'), { ...process.env, READ_ALOUD_MODEL: dirOf('natural'), READ_ALOUD_KITTEN: dirOf('light') });
      worker = w;
      w.on(m => {
        if (m.ready) return resolve();
        if (m.exit) { if (worker === w) { worker = null; ready = null; } reject(new Error('The voice stopped')); for (const [, p] of pending) p.reject(new Error('The voice stopped')); pending.clear(); return; }
        const p = pending.get(m.id); if (!p) return;
        pending.delete(m.id); clearTimeout(p.timer);
        m.error ? p.reject(new Error(m.error)) : p.resolve({ rate: m.rate, pcm: m.pcm });
      });
    });
    return ready;
  }

  const engineArg = name => { if (!ENGINES[name]) throw new Error('Unknown voice set'); return name; };
  ctx.handle('status', async () => ({ runtime: hasRuntime(), platform: ctx.platform,
    engines: Object.fromEntries(await Promise.all(Object.entries(ENGINES).map(async ([name, e]) => [name, { installed: await check(name), voices: e.voices, megabytes: e.megabytes }]))) }));
  ctx.handle('download', async name => {
    engineArg(name);
    if (abort) throw new Error('Already downloading');
    abort = new AbortController();
    try { await download(dirOf(name), ENGINES[name], { signal: abort.signal, progress: (done, total) => ctx.emit('progress', { engine: name, done, total }) }); }
    finally { abort = null; }
    return { installed: true };
  });
  ctx.handle('cancelDownload', () => { abort?.abort(); return true; });
  ctx.handle('remove', async name => { engineArg(name); stopWorker(); await fs.promises.rm(dirOf(name), { recursive: true, force: true }); return { installed: false }; });
  ctx.handle('synth', async (text, voice, speed) => {
    if (typeof text !== 'string' || !text.trim() || text.length > 1200) throw new Error('Nothing to read');
    const name = engineOf(voice), e = ENGINES[name];
    if (!e.voices.some(v => v.id === voice)) voice = e.voices[0].id;
    speed = Math.min(2, Math.max(0.6, Number(speed) || 1));
    if (!(await check(name))) throw new Error('Download this voice first');
    await start();
    touch();
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('The voice took too long')); stopWorker(); }, TIMEOUT_MS);
      pending.set(id, { resolve: r => { touch(); resolve(r); }, reject, timer });
      worker.send({ id, engine: name, text, voice: voice.replace(/^k:/, ''), speed });
    });
  });
  ctx.onDispose(() => { abort?.abort(); stopWorker(); });
}
module.exports = { activate };
