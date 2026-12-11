'use strict';
/*
 * A sealed vault kept in a cloud folder (iCloud Drive, Dropbox) and opened on two computers: each writes only its own
 * `journal/<device>/` folder, so the cloud never has two edits of one file to reconcile. This notices when another
 * device's journal grows and re-reads the manifest, so its changes appear here without reopening the vault.
 *
 * fs.watch on macOS drops events, so a slow poll of the other devices' journal file sizes backs it up.
 * Both are unref'd: a watcher never keeps the app (or a test) alive on its own.
 */
const fs = require('node:fs');
const path = require('node:path');

async function signature(dir, self) {
  const parts = [];
  let devices = [];
  try { devices = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return ''; }
  for (const d of devices) {
    if (!d.isDirectory() || d.name === self) continue;
    let files = [];
    try { files = await fs.promises.readdir(path.join(dir, d.name)); } catch { continue; }
    for (const f of files.sort()) {
      try { const st = await fs.promises.stat(path.join(dir, d.name, f)); parts.push(`${d.name}/${f}:${st.size}:${st.mtimeMs}`); } catch { /* moving */ }
    }
  }
  return parts.join('|');
}

/** Watch `backend`'s journal for other devices' records; returns a stop function. */
function watchJournal(backend, { pollMs = 30000, debounceMs = 400 } = {}) {
  const dir = path.join(backend.dir, 'journal');
  const self = backend.deviceId;
  let timer = null, stopped = false, last = null;
  const check = async () => {
    timer = null;
    if (stopped || backend.closed) return;
    const now = await signature(dir, self);
    if (now === last) return;
    last = now;
    try { await backend.serial(() => backend.refresh()); } catch { /* closed while reading: nothing to show */ }
  };
  const soon = () => { if (!stopped && !timer) { timer = setTimeout(check, debounceMs); timer.unref?.(); } };
  signature(dir, self).then((s) => { last = s; });
  let watcher = null;
  try {
    watcher = fs.watch(dir, { recursive: true }, (_event, file) => {
      if (file && String(file).split(path.sep)[0] === self) return; // our own records
      soon();
    });
    watcher.on('error', () => {});
    watcher.unref?.();
  } catch { /* no recursive watch here: the poll still runs */ }
  const poll = setInterval(soon, pollMs);
  poll.unref?.();
  return () => { stopped = true; clearInterval(poll); if (timer) clearTimeout(timer); watcher?.close(); };
}

module.exports = { watchJournal, signature };
