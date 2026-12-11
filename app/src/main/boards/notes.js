'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const appFiles = require('../appFiles');
const { capture, assertCurrent } = require('../vaultBoundary');
const { TaskIdentity } = require('../taskIdentity');
const { pathKey } = require('../collab/paths');
class OverviewNotes {
  constructor({ vault, workflows, pins, dataDir, boards }) {
    Object.assign(this, { vault, workflows, pins, dataDir, boards }); this.queue = Promise.resolve();
    this.identity = new TaskIdentity(path.join(dataDir, 'overview-identities'));
  }
  async scope(withRuntime = true) {
    const owner = capture(this.vault), runtime = withRuntime ? await this.workflows.current() : null; assertCurrent(this.vault, owner);
    await this.identity.resolve(owner.root); assertCurrent(this.vault, owner);
    return { owner, runtime, file: path.join(this.dataDir, 'overview-notes', `${this.identity.keys.get(owner.root)}.json`) };
  }
  serial(fn) { const p = this.queue.then(fn, fn); this.queue = p.catch(() => {}); return p; }
  async registry(scope, fn) {
    const data = await appFiles.readJson(scope.file, () => ({}));
    const result = await fn(data); assertCurrent(this.vault, scope.owner);
    await appFiles.writeText(scope.file, JSON.stringify(data)); return result;
  }
  async identify(scope, rel) {
    const s = scope.runtime.shared;
    this.vault.notePath(rel);
    if (!s.local) {
      const id = s.docs.byPath().get(pathKey(rel));
      if (!id) throw new Error('This note has not synchronized yet'); return id;
    }
    const stat = await fs.stat(this.vault.resolve(rel)); assertCurrent(this.vault, scope.owner);
    return this.registry(scope, data => {
      const match = Object.entries(data).find(([, v]) => v.path === rel && !v.removed || v.ino === `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`);
      const id = match?.[0] || crypto.randomBytes(16).toString('hex');
      data[id] = { ...(data[id] || {}), path: rel, ino: `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`, removed: false }; return id;
    });
  }
  async choices() {
    return this.serial(async () => {
      const scope = await this.scope(), bookmarks = this.pins.bookmarks ? await this.pins.bookmarks() : null, pins = bookmarks ? { pins: require('../pinboard').ownPaths(bookmarks.own).map(path => ({ path })), canPin: true } : await this.pins.general(), out = [];
      for (const pin of pins.pins) if (!/^[a-z][a-z0-9+.-]*:/i.test(pin.path) && /\.(md|markdown|txt)$/i.test(pin.path)) out.push({ id: await this.identify(scope, pin.path), path: pin.path });
      assertCurrent(this.vault, scope.owner); return { notes: out, canCreate: pins.canPin && !pins.blocked };
    });
  }
  async resolve(scope, id) {
    const s = scope.runtime.shared;
    let rel;
    let textId = id;
    if (!s.local) {
      rel = s.docs.layout().get(id);
      if (!rel) {
        const data = await appFiles.readJson(scope.file, () => ({})), old = data[id];
        if (old && !old.removed) {
          textId = old.sharedId || s.docs.byPath().get(pathKey(old.path));
          rel = s.docs.layout().get(textId);
        }
      }
    }
    else {
      const data = await appFiles.readJson(scope.file, () => ({})), entry = data[id];
      if (entry && !entry.removed) {
        rel = entry.path;
        try { await fs.stat(this.vault.resolve(rel)); } catch (e) {
          if (e.code !== 'ENOENT') throw e;
          rel = null;
          const visit = async entries => { for (const file of entries) {
            if (file.kind === 'dir') await visit(file.children || []);
            else if (/\.(md|markdown|txt)$/i.test(file.path)) {
              const stat = await fs.stat(this.vault.resolve(file.path));
              if (`${stat.dev}:${stat.ino}:${stat.birthtimeMs}` === entry.ino) rel = file.path;
            }
          } };
          await visit(await this.vault.tree());
          if (rel) await this.registry(scope, d => { d[id].path = rel; });
        }
      }
    }
    if (!rel) throw new Error('The Overview note is unavailable');
    this.vault.notePath(rel);
    const read = !s.local ? { content: (await s.docs.text(textId)).getText('body').toString() } : await this.vault.read(rel);
    const stat = s.local ? await fs.stat(this.vault.resolve(rel)) : null;
    assertCurrent(this.vault, scope.owner);
    await this.registry(scope, d => { d[id] = { ...(d[id] || {}), path: rel, savedCopy: read.content,
      ...(stat ? { ino: `${stat.dev}:${stat.ino}:${stat.birthtimeMs}` } : { sharedId: textId }) }; });
    return { content: read.content, path: rel, note: textId };
  }
  async read(source) {
    return this.serial(async () => {
      const plan = await this.boards.inspect(source);
      if (plan.overview.kind === 'inline') return { ...plan.overview, available: true };
      const scope = await this.scope();
      try { return { kind: 'note', note: plan.overview.note, available: true, ...await this.resolve(scope, plan.overview.note) }; }
      catch (e) {
        assertCurrent(this.vault, scope.owner);
        const data = await appFiles.readJson(scope.file, () => ({}));
        return { kind: 'note', note: plan.overview.note, available: false, content: '', savedCopy: data[plan.overview.note]?.savedCopy ?? null, reason: e.message };
      }
    });
  }
  async change(input, guard = () => {}) {
    const scope = await this.scope(), check = () => { assertCurrent(this.vault, scope.owner); guard(); };
    const current = await this.boards.inspect(input.source); check();
    if (current.revision !== input.expectedRevision) throw new Error('The board changed. Reload before editing.');
    if (!current.admin) throw new Error('Only administrators can change the Overview source');
    let overview, created = null;
    if (input.action === 'link') {
      const choices = await this.choices(); check();
      if (!choices.notes.some(n => n.id === input.note)) throw new Error('Choose a bookmarked note');
      await this.serial(() => this.resolve(scope, input.note)); check(); overview = { kind: 'note', note: input.note, content: '' };
    } else if (input.action === 'unlink' || input.action === 'create') {
      const read = await this.read(input.source); check();
      const content = read.available ? read.content : input.useSavedCopy === true ? read.savedCopy : null;
      if (typeof content !== 'string') throw new Error('Recover the missing note or explicitly keep its saved copy');
      overview = { kind: 'inline', note: null, content };
      if (input.action === 'create') {
        if (!this.pins.setBookmark && !(await this.pins.general()).canPin) throw new Error('You cannot pin a note for this vault'); check();
        if (typeof input.path !== 'string' || !/\.(md|markdown|txt)$/i.test(input.path)) throw new Error('Choose a note filename');
        await this.vault.create(input.path, content, { guard: check }); check(); created = input.path;
        if (!scope.runtime.shared.local) await scope.runtime.shared.bridge.reconcile();
        await (this.pins.setBookmark ? this.pins.setBookmark(input.path, true) : this.pins.setGeneral(input.path, true)); check();
        overview = { kind: 'note', note: await this.serial(() => this.identify(scope, input.path)), content: '' };
      }
    } else throw new Error('Unknown Overview source change');
    try {
      const result = await this.boards.apply({ operationId: input.operationId, source: input.source, expectedRevision: input.expectedRevision,
        changes: [{ action: 'overview', value: overview }] }, { guard: check, sourceChange: true });
      return { board: result, created };
    } catch (e) { if (created) throw new Error(`${e.message}. Your Overview content remains in ${created}.`); throw e; }
  }
  moved(from, to, owner) { return this.serial(async () => { if (owner) assertCurrent(this.vault, owner); const scope = await this.scope(false); await this.registry(scope, d => {
    for (const e of Object.values(d)) if (e.path === from || e.path?.startsWith(`${from}/`)) e.path = to + e.path.slice(from.length);
  }); }); }
  removed(rel, owner) { return this.serial(async () => { if (owner) assertCurrent(this.vault, owner); const scope = await this.scope(false); await this.registry(scope, d => {
    for (const e of Object.values(d)) if (e.path === rel || e.path?.startsWith(`${rel}/`)) e.removed = true;
  }); }); }
}
module.exports = { OverviewNotes };
