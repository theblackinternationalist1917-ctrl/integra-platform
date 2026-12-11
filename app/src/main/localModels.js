'use strict';
/*
 * Local models: a short list of popular open models Integra can download and run on this computer
 * (the engine's provider `local`, integra_runtime/local_server.py). Settings → AI shows them;
 * one click downloads, one removes.
 *
 * Each entry is pinned: a Hugging Face repository at one revision, one file, its size and SHA-256.
 * A download is checked against that hash before it is used, so a file that changed upstream, or
 * arrived damaged, is refused rather than run. Downloads resume where they stopped (the partial file
 * is kept as `<file>.part`), report their progress, and can be cancelled.
 *
 * Models live in `<userData>/models/`. Removing one deletes its file, and any partial download.
 */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const https = require('node:https');
const crypto = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const GB = 2 ** 30;
/** `memory`: the RAM a Mac should have (GB) to run it comfortably beside other apps. */
const CATALOG = [
  { id: 'qwen3.5-0.8b', name: 'Qwen 3.5 0.8B', maker: 'Alibaba', licence: 'Apache-2.0', memory: 4,
    about: 'Compact general-purpose model and the base for RED 0.8B.',
    repo: 'unsloth/Qwen3.5-0.8B-GGUF', revision: 'ed4bdcdbcce9f095bb49e8759176c64e45fa294b', file: 'Qwen3.5-0.8B-Q4_K_M.gguf',
    bytes: 532517120, sha256: 'bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517' },
  { id: 'qwen3.5-2b', name: 'Qwen 3.5 2B', maker: 'Alibaba', licence: 'Apache-2.0', memory: 8,
    about: 'General-purpose model with 2 billion parameters.',
    repo: 'unsloth/Qwen3.5-2B-GGUF', revision: 'f6d5376be1edb4d416d56da11e5397a961aca8ae', file: 'Qwen3.5-2B-Q4_K_M.gguf',
    bytes: 1280835840, sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223' },
  { id: 'lfm2.5-2.6b', name: 'LFM2.5 2.6B', maker: 'Liquid AI', licence: 'LFM Open License (free below $10M revenue)', memory: 8,
    about: 'General-purpose model with 2.6 billion parameters. Commercial use is free only below $10M annual revenue.',
    repo: 'LiquidAI/LFM2.5-2.6B-GGUF', revision: 'e7caca5d835a3901a8e0d63e94009429bafafdfc', file: 'LFM2.5-2.6B-QAD-Q4_0.gguf',
    bytes: 1593894944, sha256: 'a247afd6414918eac8e520a9e6137dc271235461ecbe1180462221d5b8d40b03' },
  { id: 'qwen3.5-4b', name: 'Qwen 3.5 4B', maker: 'Alibaba', licence: 'Apache-2.0', memory: 8,
    about: 'General-purpose 4B hybrid-attention model (3:1 Gated DeltaNet); fits 8 GB Apple Silicon & 16 GB PCs.',
    repo: 'unsloth/Qwen3.5-4B-GGUF', revision: 'e87f176479d0855a907a41277aca2f8ee7a09523', file: 'Qwen3.5-4B-Q4_K_M.gguf', bytes: 2740937888, sha256: '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4' },
  { id: 'gemma-4-e4b', name: 'Gemma 4 E4B', maker: 'Google', licence: 'Apache-2.0', memory: 16,
    about: 'General-purpose model with 4 billion effective parameters, built for on-device use.',
    repo: 'unsloth/gemma-4-E4B-it-GGUF', revision: 'bfc15c382204943c3a8fff0c750b94ae2364d7a3', file: 'gemma-4-E4B-it-Q4_K_M.gguf', bytes: 4977171584, sha256: '85a896a047553e842f25297ee5b031d64ff30147d9c4af17b1e4b394cd1fab87' },
  { id: 'granite-4.2-8b', name: 'Granite 4.2 8B', maker: 'IBM', licence: 'Apache-2.0', memory: 16,
    about: 'General-purpose model with 8 billion parameters.',
    repo: 'ibm-granite/granite-4.2-8b-GGUF', revision: '93f3f6a8938ee922b784cf4e5b4203cd3428df8f', file: 'granite-4.2-8b-Q4_K_M.gguf', bytes: 5347917952, sha256: '16a9369d0805f80b7377d25d87f937a90c05dc04ad79173a52001e42c9aab311' },
  { id: 'qwen3.5-9b', name: 'Qwen 3.5 9B', maker: 'Alibaba', licence: 'Apache-2.0', memory: 24,
    about: 'General-purpose model with 9 billion parameters.',
    repo: 'unsloth/Qwen3.5-9B-GGUF', revision: '3885219b6810b007914f3a7950a8d1b469d598a5', file: 'Qwen3.5-9B-Q4_K_M.gguf', bytes: 5680522464, sha256: '03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8' },
];

function localModels(userData, { catalog = CATALOG, get = https.get } = {}) {
  const dir = path.join(userData, 'models');
  const customFile = path.join(dir, 'custom.json');
  const active = new Map();      // id → {controller, received, total}
  const loadCustom = () => {
    try { const raw = JSON.parse(fs.readFileSync(customFile, 'utf8')); return Array.isArray(raw) ? raw : []; }
    catch { return []; }
  };
  const saveCustom = async (items) => {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    await fsp.writeFile(customFile, JSON.stringify(items, null, 2), { mode: 0o600 });
  };
  const byId = (id) => {
    const entry = catalog.find((m) => m.id === id);
    if (!entry) throw new Error('Unknown model');
    return entry;
  };
  const customById = (id) => loadCustom().find((m) => m.id === id) || null;
  const fileOf = (entry) => (entry.customPath ? entry.customPath : path.join(dir, entry.file));
  const sizeOf = async (file) => (await fsp.stat(file).catch(() => null))?.size ?? 0;

  /** Every model (catalog + user-installed custom GGUFs such as Red, Blue, or community drops). */
  async function list() {
    const memory = Math.round(os.totalmem() / GB);
    const free = await fsp.statfs(fs.existsSync(dir) ? dir : userData).then((s) => s.bavail * s.bsize).catch(() => null);
    const models = [];
    for (const m of catalog) {
      const have = await sizeOf(fileOf(m));
      const partial = await sizeOf(`${fileOf(m)}.part`);
      const job = active.get(m.id);
      models.push({ id: m.id, name: m.name, maker: m.maker, licence: m.licence, about: m.about,
        bytes: m.bytes, memory: m.memory, suits: memory >= m.memory,
        state: job ? 'downloading' : have === m.bytes ? 'installed' : partial ? 'partial' : 'absent',
        received: job ? job.received : partial, file: m.file });
    }
    for (const c of loadCustom()) {
      const have = await sizeOf(c.customPath);
      if (!have) continue;
      const neededGb = Math.max(8, Math.ceil((have * 1.6) / GB));
      models.push({ id: c.id, name: c.name, maker: c.maker || 'Local import', licence: c.licence || 'Custom GGUF',
        about: c.about || 'Installed locally from a GGUF file.', bytes: have, memory: neededGb,
        suits: memory >= neededGb, state: 'installed', received: have, file: path.basename(c.customPath), custom: true });
    }
    return { models, memory, free, arch: process.arch };
  }

  /** The file for a downloaded or locally imported model, or null: what the engine is given to run. */
  function pathOf(id) {
    const custom = customById(id);
    if (custom) return fs.existsSync(custom.customPath) ? custom.customPath : null;
    try {
      const entry = byId(id);
      const file = fileOf(entry);
      return fs.existsSync(file) && fs.statSync(file).size === entry.bytes ? file : null;
    } catch { return null; }
  }

  /** Install any local `.gguf` file (e.g. Red, Blue, or a Commons/Network model) into `<userData>/models/`. */
  async function importLocal(sourcePath, { name = null, about = null } = {}) {
    const abs = path.resolve(String(sourcePath || ''));
    if (!abs.toLowerCase().endsWith('.gguf') || !fs.existsSync(abs)) {
      throw new Error('Choose a valid .gguf model file.');
    }
    const base = path.basename(abs, path.extname(abs));
    const slug = base.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'local-model';
    const id = `local-${slug}`;
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    const dest = path.join(dir, `${id}.gguf`);
    if (path.resolve(dest) !== abs) await fsp.copyFile(abs, dest);
    const items = loadCustom().filter((m) => m.id !== id);
    items.push({ id, name: name || base, customPath: dest, about: about || 'Installed locally from a GGUF file.' });
    await saveCustom(items);
    return { id, installed: true };
  }

  /** One HTTPS GET, following redirects (Hugging Face sends files from its CDN), from `start` bytes. */
  function request(url, start, signal, hops = 0) {
    return new Promise((resolve, reject) => {
      if (!url.startsWith('https://')) return reject(new Error('Downloads are over HTTPS only'));
      const req = get(url, { signal, headers: { 'User-Agent': 'Integra', ...(start ? { Range: `bytes=${start}-` } : {}) } }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && hops < 5) {
          res.resume();
          return resolve(request(new URL(res.headers.location, url).toString(), start, signal, hops + 1));
        }
        if (res.statusCode !== 200 && res.statusCode !== 206) { res.resume(); return reject(new Error(`The download server answered ${res.statusCode}`)); }
        resolve(res);
      });
      req.on('error', reject);
    });
  }

  /** Download a model, resuming a partial file; `progress({id, received, total})` as it goes. */
  async function download(id, progress = () => {}) {
    const entry = byId(id);
    if (active.has(id)) throw new Error(`${entry.name} is already downloading`);
    if (pathOf(id)) return { installed: true };
    await fsp.mkdir(dir, { recursive: true });
    const file = fileOf(entry);
    const part = `${file}.part`;
    let start = await sizeOf(part);
    if (start > entry.bytes) { await fsp.rm(part, { force: true }); start = 0; }
    const { bavail, bsize } = await fsp.statfs(dir);
    if ((entry.bytes - start) + 512 * 2 ** 20 > bavail * bsize) {
      throw new Error(`${entry.name} needs ${((entry.bytes - start) / GB).toFixed(1)} GB of free disk space`);
    }
    const controller = new AbortController();
    const job = { controller, received: start, total: entry.bytes };
    active.set(id, job);
    try {
      let hash = crypto.createHash('sha256');
      if (start) await new Promise((resolve, reject) => fs.createReadStream(part).on('data', (c) => hash.update(c)).on('end', resolve).on('error', reject));
      const url = `https://huggingface.co/${entry.repo}/resolve/${entry.revision || 'main'}/${entry.file}`;
      const res = await request(url, start, controller.signal);
      if (res.statusCode === 206) {
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers['content-range'] || '');
        if (!range || Number(range[1]) !== start || Number(range[2]) < start || Number(range[2]) >= entry.bytes
          || Number(range[3]) !== entry.bytes) {
          res.destroy();
          throw new Error(`${entry.name} sent an unexpected download range. Try again.`);
        }
      }
      if (start && res.statusCode === 200) { hash = crypto.createHash('sha256'); start = 0; job.received = 0; }   // sent whole: start over
      const out = fs.createWriteStream(part, { flags: start ? 'a' : 'w' });
      let last = 0;
      const limit = new Transform({ transform(chunk, _encoding, done) {
          if (job.received + chunk.length > entry.bytes) {
            const error = new Error(`${entry.name} sent more data than its pinned size, so it was deleted. Try again.`);
            error.code = 'MODEL_OVERSIZE';
            return done(error);
          }
          hash.update(chunk);
          job.received += chunk.length;
          if (Date.now() - last > 250) { last = Date.now(); progress({ id, received: job.received, total: entry.bytes }); }
          done(null, chunk);
        } });
      await pipeline(res, limit, out, { signal: controller.signal });
      progress({ id, received: job.received, total: entry.bytes });
      if (job.received !== entry.bytes || hash.digest('hex') !== entry.sha256) {
        await fsp.rm(part, { force: true });
        throw new Error(`${entry.name} did not arrive intact, so it was deleted. Try again.`);
      }
      await fsp.rename(part, file);
      return { installed: true };
    } catch (err) {
      if (controller.signal.aborted) return { cancelled: true };
      if (err.code === 'MODEL_OVERSIZE') await fsp.rm(part, { force: true });
      throw err;
    } finally {
      active.delete(id);
    }
  }

  /** Stop a download; the partial file is kept, so the next download resumes it. */
  function cancel(id) {
    active.get(id)?.controller.abort();
    return true;
  }

  /** Delete a model, and any partial download of it. */
  async function remove(id) {
    const custom = customById(id);
    if (custom) {
      await fsp.rm(custom.customPath, { force: true });
      await saveCustom(loadCustom().filter((m) => m.id !== id));
      return true;
    }
    const entry = byId(id);
    cancel(id);
    await fsp.rm(fileOf(entry), { force: true });
    await fsp.rm(`${fileOf(entry)}.part`, { force: true });
    return true;
  }

  return { list, download, cancel, remove, importLocal, pathOf, dir };
}

module.exports = { localModels, CATALOG };
