'use strict';
/*
 * The journal: sealed records of what changed, one folder per device (`journal/<device>/`). A
 * device writes only its own folder, so two Macs sharing the vault through a cloud folder never
 * write the same file. Each record is its own small file, written to a temporary name, flushed,
 * and renamed.
 *
 *   <seq, 10 digits>.ijr   one record
 *   <seq, 10 digits>.ijs   a snapshot: every record of this device up to seq, in one file
 *
 * A record that cannot be opened (a copy still arriving, or damage) is skipped and reported in
 * `problems`; it is never renamed away or treated as empty, and is tried again on the next read.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { random, seal, open } = require('./crypto');
const { syncDir } = require('./object');

const SNAPSHOT_RECORDS = 5000;
const SNAPSHOT_BYTES = 4 * 1024 * 1024;
const SAFE_DEVICE = /^[A-Za-z0-9_-]{1,64}$/;
const pad = (n) => String(n).padStart(10, '0');
const ad = (kind, device, seq) => Buffer.from(`integra/journal/${kind}/${device}/${seq}`);

class Journal {
  constructor(root, { vbk, device }) {
    if (!SAFE_DEVICE.test(device)) throw new Error('Bad device id');
    this.root = path.join(root, 'journal');
    this.vbk = vbk;
    this.device = device;
    this.seq = 0;
    this.sinceSnapshot = { records: 0, bytes: 0 };
    this.limits = { records: SNAPSHOT_RECORDS, bytes: SNAPSHOT_BYTES };
  }

  folder(device = this.device) { return path.join(this.root, device); }

  /** Read every device's records. Also sets this journal's next sequence number. */
  async readAll() {
    const records = new Map();
    const problems = [];
    let devices = [];
    try { devices = (await fs.readdir(this.root, { withFileTypes: true })).filter((d) => d.isDirectory() && SAFE_DEVICE.test(d.name)).map((d) => d.name); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    for (const device of devices) {
      let names = [];
      try { names = await fs.readdir(this.folder(device)); } catch { continue; }
      const entries = names.map((n) => /^(\d{10})\.(ijr|ijs)$/.exec(n)).filter(Boolean).sort((a, b) => (a[2] === b[2] ? 0 : a[2] === 'ijs' ? -1 : 1) || a[1].localeCompare(b[1]));
      let top = 0; let count = 0; let bytes = 0;
      for (const [name, digits, ext] of entries) {
        const seq = Number(digits);
        try {
          const box = await fs.readFile(path.join(this.folder(device), name));
          const body = JSON.parse(open(this.vbk, box, ad(ext, device, seq)).toString('utf8'));
          for (const r of ext === 'ijs' ? body : [body]) {
            if (r && r.device === device && Number.isInteger(r.seq)) records.set(`${device}:${r.seq}`, r);
          }
          top = Math.max(top, seq);
          if (ext === 'ijr') { count += 1; bytes += box.length; } // what a snapshot would still fold in
        } catch (error) { problems.push({ file: `${device}/${name}`, why: error.code || error.message }); }
      }
      if (device === this.device) {
        // Never reuse a sequence number, even one whose file is not readable right now.
        const names2 = entries.map((e) => Number(e[1]));
        this.seq = Math.max(top, ...names2, 0);
        this.sinceSnapshot = { records: count, bytes };
      }
    }
    return { records: [...records.values()], problems };
  }

  /** Append one record for this device (`hlc` already set by the caller). Returns it with its seq. */
  async append(record) {
    const seq = this.seq + 1;
    const full = { ...record, seq, device: this.device };
    const box = seal(this.vbk, Buffer.from(JSON.stringify(full)), ad('ijr', this.device, seq));
    const dir = this.folder();
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${pad(seq)}.ijr`);
    const temp = `${file}.tmp-${random(6).toString('hex')}`;
    const handle = await fs.open(temp, 'wx', 0o600);
    try { await handle.writeFile(box); await handle.sync(); } finally { await handle.close(); }
    try { await fs.rename(temp, file); } catch (error) { await fs.rm(temp, { force: true }); throw error; }
    await syncDir(dir);
    this.seq = seq;
    this.sinceSnapshot.records += 1; this.sinceSnapshot.bytes += box.length;
    return full;
  }

  needsSnapshot() {
    return this.sinceSnapshot.records >= this.limits.records || this.sinceSnapshot.bytes >= this.limits.bytes;
  }

  /** Fold this device's own records into one snapshot file, then remove the files it replaces. */
  async snapshot() {
    const { records } = await this.readAll();
    const mine = records.filter((r) => r.device === this.device).sort((a, b) => a.seq - b.seq);
    if (mine.length < 2) return false;
    const top = mine[mine.length - 1].seq;
    const dir = this.folder();
    const file = path.join(dir, `${pad(top)}.ijs`);
    const box = seal(this.vbk, Buffer.from(JSON.stringify(mine)), ad('ijs', this.device, top));
    const temp = `${file}.tmp-${random(6).toString('hex')}`;
    const handle = await fs.open(temp, 'wx', 0o600);
    try { await handle.writeFile(box); await handle.sync(); } finally { await handle.close(); }
    await fs.rename(temp, file);
    await syncDir(dir);
    // The snapshot is on disk and flushed; only now are the records it holds removable.
    for (const name of await fs.readdir(dir)) {
      const m = /^(\d{10})\.(ijr|ijs)$/.exec(name);
      if (m && Number(m[1]) <= top && name !== path.basename(file)) await fs.rm(path.join(dir, name), { force: true });
    }
    this.sinceSnapshot = { records: 0, bytes: 0 };
    return true;
  }
}

module.exports = { Journal, SNAPSHOT_RECORDS, SNAPSHOT_BYTES };
