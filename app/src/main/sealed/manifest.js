'use strict';
/*
 * The manifest: what the vault holds, folded from every device's journal records in hybrid-clock
 * order. The same records always give the same manifest on every device.
 *
 * Conflicts keep both. A `put` records the object it replaced (`base`); if the path now holds some
 * other object, two devices changed the file without seeing each other. The later one stays at the
 * path, the earlier one moves to "<name> (conflicted copy)". A `delete` whose `base` is no longer
 * current is ignored, so a delete never discards an edit it did not see.
 */
const compare = (a, b) => (a.hlc < b.hlc ? -1 : a.hlc > b.hlc ? 1 : 0);

function conflictName(file, taken) {
  const dot = file.lastIndexOf('.');
  const slash = file.lastIndexOf('/');
  const [stem, ext] = dot > slash + 1 ? [file.slice(0, dot), file.slice(dot)] : [file, ''];
  for (let n = 1; ; n += 1) {
    const candidate = `${stem} (conflicted copy${n > 1 ? ` ${n}` : ''})${ext}`;
    if (!taken(candidate)) return candidate;
  }
}

const entryOf = (r) => ({ path: r.path, objectId: r.objectId, size: r.size, mtime: r.mtime, sha256: r.sha256, kind: r.kind || 'file', keyring: r.keyring || 'base', hlc: r.hlc, device: r.device });

class Manifest {
  constructor() {
    this.files = new Map(); // path → entry
    this.folders = new Set(); // folders made on purpose, so an empty one survives
    this.trash = []; // { path, entry, deleted: hlc }
    this.referenced = new Set(); // every object id any record ever named
    this.conflicts = []; // { path, keptAs }
    this.ignored = []; // records that could not apply, with a reason
  }

  static fold(records) {
    const m = new Manifest();
    for (const record of [...records].sort(compare)) m.apply(record);
    return m;
  }

  /** Apply one record. Records must arrive in clock order (own new records always do). */
  apply(r) {
    if (r.objectId) this.referenced.add(r.objectId);
    const files = this.files;
    const displace = (target) => {
      const old = files.get(target);
      if (!old) return;
      const keptAs = conflictName(target, (p) => files.has(p));
      files.set(keptAs, { ...old, path: keptAs });
      this.conflicts.push({ path: target, keptAs });
    };
    switch (r.op) {
      case 'put': {
        const current = files.get(r.path);
        if (current && current.objectId !== (r.base || null) && current.objectId !== r.objectId) displace(r.path);
        files.set(r.path, entryOf(r));
        break;
      }
      case 'move': {
        const from = files.get(r.from);
        if (!from || (r.base && from.objectId !== r.base)) { this.ignored.push({ record: r, why: 'nothing to move' }); break; }
        files.delete(r.from);
        const there = files.get(r.path);
        if (there && there.objectId !== from.objectId) displace(r.path);
        files.set(r.path, { ...from, path: r.path, hlc: r.hlc, device: r.device });
        break;
      }
      case 'delete': {
        const current = files.get(r.path);
        if (!current || (r.base && current.objectId !== r.base)) { this.ignored.push({ record: r, why: 'changed since' }); break; }
        files.delete(r.path);
        this.trash.push({ path: r.path, entry: current, deleted: r.hlc });
        break;
      }
      case 'restore': {
        const at = this.trash.findIndex((t) => t.path === r.path && (!r.objectId || t.entry.objectId === r.objectId));
        if (at < 0) { this.ignored.push({ record: r, why: 'not in recently deleted' }); break; }
        const [item] = this.trash.splice(at, 1);
        const target = files.has(r.path) ? conflictName(r.path, (p) => files.has(p)) : r.path;
        files.set(target, { ...item.entry, path: target, hlc: r.hlc, device: r.device });
        break;
      }
      case 'mkdir': this.folders.add(r.path); break;
      case 'rmdir': this.folders.delete(r.path); break;
      case 'purge': {
        const at = this.trash.findIndex((t) => t.path === r.path && (!r.objectId || t.entry.objectId === r.objectId));
        if (at >= 0) this.trash.splice(at, 1);
        break;
      }
      default: this.ignored.push({ record: r, why: 'unknown operation' });
    }
  }
}

module.exports = { Manifest, conflictName };
