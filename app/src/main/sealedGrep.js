'use strict';
/*
 * `vault.grep` for a sealed vault (plan 06 §5.4). ripgrep cannot read ciphertext, so the notes are
 * decrypted by `Vault` and scanned here with JS regular expressions, in a worker thread that is
 * terminated if a batch runs past its budget. Same inputs and result shape as ripgrep.search.
 *
 * Decrypted text is kept in a bounded in-memory cache keyed by the sealed content hash, so the
 * second query over a vault does no decryption. It lives in this process only and goes with it.
 */
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { spacing } = require('./ripgrep');

const BATCH_CHARS = 8 * 1024 * 1024;
const CACHE_CHARS = 48 * 1024 * 1024;
const cache = new Map(); // `${vault}:${version}` -> text, oldest first
let cached = 0;

function remember(key, text) {
  cache.set(key, text); cached += text.length;
  for (const [k, v] of cache) { if (cached <= CACHE_CHARS) break; cache.delete(k); cached -= v.length; }
}

async function textOf(vault, rel, maxBytes) {
  const stat = await vault.stat(rel);
  if (stat.size > maxBytes) return null;
  const key = `${vault.sealed.vaultId}:${stat.version}`;
  if (cache.has(key)) { const text = cache.get(key); cache.delete(key); cache.set(key, text); return text; }
  const text = (await vault.readBytes(rel)).toString('utf8');
  remember(key, text);
  return text;
}

function scan(worker, message, budgetMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { worker.terminate(); reject(new Error('The search took too long; narrow the text or the notes')); }, budgetMs);
    worker.once('message', (reply) => { clearTimeout(timer); reply.error ? reject(new Error(reply.error)) : resolve(reply.found); });
    worker.once('error', (error) => { clearTimeout(timer); reject(error); });
    worker.postMessage(message);
  });
}

/**
 * Lines matching `text` in the sealed vault's `files` (vault-relative paths).
 * → `{ files: [{ path, count, hits: [{ line, text, at }], content }] }`; `content` rides along so
 * the caller can compute the revision it reports without a second decryption.
 */
async function search(vault, files, { text, regex = false, perNote = 5, maxBytes = 3 * 1024 * 1024, budgetMs = 2000 }) {
  const pattern = regex ? text : spacing(text);
  new RegExp(pattern, 'i'); // a bad pattern is the caller's error, with the engine's own message
  const worker = new Worker(path.join(__dirname, 'grepWorker.js'));
  const out = [];
  try {
    const flush = async (batch) => {
      if (!batch.length) return;
      const found = await scan(worker, { id: 1, pattern, flags: 'i', perNote, files: batch }, budgetMs);
      const by = new Map(batch.map((b) => [b.path, b.content]));
      for (const f of found) out.push({ ...f, content: by.get(f.path) });
    };
    let batch = [], chars = 0;
    for (const rel of files) {
      let content;
      try { content = await textOf(vault, rel, maxBytes); } catch { continue; } // vanished or unreadable: not a match
      if (content === null) continue;
      batch.push({ path: rel, content }); chars += content.length;
      if (chars >= BATCH_CHARS) { await flush(batch); batch = []; chars = 0; }
    }
    await flush(batch);
  } finally { await worker.terminate(); }
  return { files: out };
}

module.exports = { search, textOf };
