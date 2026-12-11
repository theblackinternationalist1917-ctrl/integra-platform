'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');

const sha256File = file => new Promise((resolve, reject) => {
  const h = crypto.createHash('sha256'); fs.createReadStream(file).on('data', d => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
});

async function installed(dir, FILES) {
  for (const f of FILES) { try { if ((await fsp.stat(path.join(dir, f.path))).size !== f.bytes) return false; } catch { return false; } }
  return true;
}

function fetchTo(url, file, onBytes, signal, redirects = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'user-agent': 'integra-read-aloud' } }, res => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume(); resolve(fetchTo(new URL(res.headers.location, url).href, file, onBytes, signal, redirects - 1)); return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`The download failed (${res.statusCode})`)); return; }
      const out = fs.createWriteStream(file, { mode: 0o600 });
      res.on('data', d => onBytes(d.length)); res.pipe(out);
      out.on('finish', resolve); out.on('error', reject); res.on('error', reject);
    });
    req.on('error', reject);
    signal?.addEventListener('abort', () => { req.destroy(new Error('Cancelled')); }, { once: true });
  });
}

/** Download every pinned file into `dir`, checking each hash before it is kept. `progress(done, total)`. */
async function download(dir, { base: BASE, files: FILES }, { progress = () => {}, signal } = {}) {
  const total = FILES.reduce((n, f) => n + f.bytes, 0); let done = 0;
  for (const f of FILES) {
    const target = path.join(dir, f.path);
    await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    try { if ((await fsp.stat(target)).size === f.bytes && await sha256File(target) === f.sha256) { done += f.bytes; progress(done, total); continue; } } catch { /* fetch it */ }
    const part = `${target}.part`; let mine = 0;
    try {
      await fetchTo(BASE + f.path, part, n => { mine += n; progress(done + mine, total); }, signal);
      if (await sha256File(part) !== f.sha256) throw new Error(`${f.path} did not match its checksum and was discarded`);
      await fsp.rename(part, target);
    } catch (error) { await fsp.rm(part, { force: true }); throw error; }
    done += f.bytes;
  }
}
module.exports = { download, installed, sha256File };
