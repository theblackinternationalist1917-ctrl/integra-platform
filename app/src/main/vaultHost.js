'use strict';
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { readHandle } = require('./noteRead');
const path = require('node:path');
const crypto = require('node:crypto');
const { openNoFollow } = require('./noFollow');
const nav = require('./vaultNav');
const { capture, assertCurrent } = require('./vaultBoundary');
const { writeGuard } = require('./writeGuard');
const { paginate, PDF_LIMIT, DOCUMENT } = require('./pdfDocument');
// Long-form text is the point of some vaults: a transcribed pamphlet runs to 600 KB, a book to a
// few MB. The engine reads a note in windows, so this only bounds what one read loads — and it
// stays under the engine's 4 MB protocol message limit once the reply is JSON-escaped.
const NOTE_LIMIT = 3 * 1024 * 1024;
const hash = text => crypto.createHash('sha256').update(text).digest('hex');

class VaultHost {
  constructor(vault, index, { extractPdf = null } = {}) {
    this.vault = vault; this.index = index; this.extractPdf = extractPdf; this.pdfs = new Map();
    this.buffers = new Map(); this.undo = new Map(); this.generation = 0; this.skillReview = false; this.seen = new Map(); this.live = null;
  }
  /** Texts the assistant read, by revision: the base a proposal was made against, for merging. */
  #remember(revision, content) { this.seen.delete(revision); this.seen.set(revision, content); if (this.seen.size > 32) this.seen.delete(this.seen.keys().next().value); }
  invalidate() { this.generation++; this.buffers.clear(); this.undo.clear(); }
  buffer({ path: name, content }) {
    if (name && typeof content === 'string') this.buffers.set(name, { content, revision: hash(content) });
  }
  async safe(name, missing = false, { documents = false } = {}) {
    const only = documents ? 'Assistant tools accept visible notes, PDFs and spreadsheets only' : 'Assistant tools accept visible markdown notes only';
    if (typeof name !== 'string' || !(/\.(md|markdown)$/i.test(name) || (documents && DOCUMENT.test(name)))
      || name.split(/[\\/]/).some(p => p.startsWith('.'))) throw new Error(only);
    // Folder access in a shared vault (collab/areaAccess.js): a note this person cannot read is not there for the assistant.
    if (this.live?.readable && !(await this.live.readable(name))) throw new Error('That note is not available to this person');
    if (this.vault.sealed) {                          // no disk path: the logical name is the target
      this.vault.resolve(name);
      if (!this.skillReview && /^Integra[/\\]Skills(?:[/\\]|$)/i.test(path.normalize(name)))
        throw new Error('Automatic vault skills are disabled until revision trust is enforced');
      return name;
    }
    // Vault.resolve checks real paths for every GUI filesystem operation.
    // A missing note is still allowed for proposals; its existing parent is checked.
    const target = this.vault.resolve(name);
    let real;
    try { real = await fs.realpath(target); }
    catch (error) {
      if (error.code !== 'ENOENT' || !missing) throw error;
      let parent = path.dirname(target), tail = [path.basename(target)];
      while (true) {
        try { real = path.join(await fs.realpath(parent), ...tail); break; }
        catch (e) { if (e.code !== 'ENOENT') throw e; tail.unshift(path.basename(parent)); parent = path.dirname(parent); }
      }
    }
    const relative = path.relative(this.vault.realRoot || this.vault.root, real);
    if (relative.split(path.sep).some(p => p.startsWith('.'))) throw new Error(only);
    if (!this.skillReview && (/^Integra[/\\]Skills(?:[/\\]|$)/i.test(path.normalize(name)) || /^Integra[/\\]Skills(?:[/\\]|$)/i.test(relative)))
      throw new Error('Automatic vault skills are disabled until revision trust is enforced');
    return real;
  }
  async read(name, missing = false) {
    if (DOCUMENT.test(String(name ?? ''))) {
      if (missing) throw new Error('The assistant reads a PDF or a spreadsheet; it never changes one');
      return this.#readPdf(name);
    }
    const owner = capture(this.vault);
    const target = await this.safe(name, missing);
    let content = '', exists = true;
    let handle;
    try {
      this.vault.resolve(name); assertCurrent(this.vault, owner);
      if (this.vault.sealed) {
        const stat = await this.vault.stat(name);
        if (stat.isDirectory) throw new Error('Assistant cannot read a non-file or hard-linked note');
        if (stat.size > NOTE_LIMIT) throw new Error('Note is too large to open safely');
        content = (await this.vault.readBytes(name)).toString('utf8');
      } else {
        handle = await openNoFollow(target, constants.O_RDONLY | constants.O_NONBLOCK);
        const stat = await handle.stat();
        if (!stat.isFile() || stat.nlink > 1) throw new Error('Assistant cannot read a non-file or hard-linked note');
        content = (await readHandle(handle, NOTE_LIMIT)).content;
      }
    } catch (e) { if (e.code !== 'ENOENT' || !missing) throw e; exists = false; }
    finally { await handle?.close(); }
    assertCurrent(this.vault, owner);
    if (exists) this.#remember(hash(content), content);
    return { path: name, content, exists, revision: hash(content),
      editor_revision: this.buffers.get(name)?.revision ?? null, author: 'unknown' };
  }
  /**
   * A PDF, as its text. The extraction happens in the page — only it has a PDF reader (pdfExtract.js
   * in main asks, js/pdfExtract.js answers) — and is cached against the file's own mtime and size.
   * What comes back is plain lines, so the engine cites and windows a PDF exactly as it does a note.
   */
  async #pdf(name) {
    const target = await this.safe(name, false, { documents: true });
    const stat = this.vault.sealed ? await this.vault.stat(name) : await fs.stat(target);
    if (this.vault.sealed ? stat.isDirectory : !stat.isFile() || stat.nlink > 1) throw new Error('Assistant cannot read a non-file or hard-linked note');
    const key = `${target}:${stat.mtimeMs}:${stat.size}`;
    const cached = this.pdfs.get(key);
    if (cached) return cached;
    if (!this.extractPdf) throw new Error('Reading a PDF needs the app window');
    const { pages } = await this.extractPdf(name);
    if (!Array.isArray(pages)) throw new Error(`${name} could not be read`);
    const { content, starts } = paginate(pages);
    if (!content.trim()) throw new Error(`${name} has no text to read${/\.pdf$/i.test(name) ? " — a scanned PDF needs OCR first" : ""}`);
    if (Buffer.byteLength(content, 'utf8') > PDF_LIMIT) throw new Error(`${name} is longer than the assistant can read at once`);
    const record = { content, starts, revision: hash(content) };
    this.pdfs.set(key, record);
    if (this.pdfs.size > 8) this.pdfs.delete(this.pdfs.keys().next().value);   // later reads extract again
    return record;
  }
  async #readPdf(name) {
    const owner = capture(this.vault);
    const record = await this.#pdf(name);
    assertCurrent(this.vault, owner);
    return { path: name, content: record.content, exists: true, revision: record.revision,
      editor_revision: null, author: 'unknown' };
  }
  /** The page a cited line of a PDF is on; null when it cannot be read (the citation still opens). */
  async pageOf(name, line) {
    if (!DOCUMENT.test(String(name ?? ''))) return null;
    let record; try { record = await this.#pdf(name); } catch { return null; }
    let page = record.starts[0]?.page ?? 1;
    for (const start of record.starts) { if (start.line <= (Number(line) || 1)) page = start.page; else break; }
    return page;
  }
  async apply(p) {
    if (DOCUMENT.test(String(p.path ?? ''))) throw new Error('The assistant reads a PDF or a spreadsheet; it never changes one');
    // A shared vault is never removed from: the note may be someone else's, and a removal has nothing to
    // merge over, so it is refused outright rather than applied or merged. The refusal reaches the model
    // as the tool's result, exactly as a full access request in a shared vault is refused.
    if ((p.remove || p.move_to) && this.live) return { ok: false, message: 'A shared vault is never removed from' };
    const generation = this.generation, owner = capture(this.vault);
    if (p.remove && (!p.exists || p.new_text !== '')) throw new Error('Invalid removal proposal');
    const writable = writeGuard(this.vault, p.path, { create: !p.exists });
    if (this.live && p.exists && await this.live.handles(p.path)) {
      writable(); return this.#applyLive(p, owner, generation);
    }
    const current = await this.read(p.path, true);
    const buffer = this.buffers.get(p.path);
    // A task's operation repeated after a crash between its write and its receipt: the note already
    // holds what it asked for, so there is nothing to write (engine tasks.py reconciles the same way).
    if (p.op_id && !p.remove && !p.move_to && current.exists && current.revision === p.new_hash && !buffer)
      return { ok: true, already_applied: true, path: p.path, old_text: current.content, new_text: current.content };
    if (current.revision !== p.old_hash || current.exists !== p.exists ||
        current.editor_revision !== p.editor_revision || (buffer && buffer.content !== current.content))
      return { ok: false, conflict: true, message: 'The note or editor changed. Request a fresh proposal.' };
    if (hash(p.new_text) !== p.new_hash) throw new Error('Proposal content hash mismatch');
    assertCurrent(this.vault, owner);
    if (p.remove) return this.#applyRemove(p, current, owner, generation, writable);
    if (p.move_to) return this.#applyMove(p, current, owner, generation, writable);
    const target = await this.safe(p.path, true);
    assertCurrent(this.vault, owner);
    writable();
    if (this.vault.sealed) return this.#applySealed(p, current, owner, generation, writable);
    await fs.mkdir(path.dirname(target), { recursive: true });
    assertCurrent(this.vault, owner);
    writable();
    const temp = target + '.integra-' + crypto.randomUUID();
    try {
      await fs.writeFile(temp, p.new_text, { flag: 'wx', mode: 0o600 });
      const check = await this.read(p.path, true);
      if (check.revision !== p.old_hash || check.exists !== p.exists ||
          check.editor_revision !== p.editor_revision ||
          (this.buffers.has(p.path) && this.buffers.get(p.path).content !== check.content)) throw new Error('Note changed during acceptance');
      if (generation !== this.generation || owner.root !== this.vault.root || owner.generation !== this.vault.generation) throw new Error('Vault session changed during acceptance');
      if (await this.safe(p.path, true) !== target) throw new Error('Note target changed during acceptance');
      assertCurrent(this.vault, owner);
      writable();
      await fs.rename(temp, target);
      assertCurrent(this.vault, owner);
    } finally { await fs.rm(temp, { force: true }); }
    this.undo.set(p.path, { ...current, new_hash: p.new_hash });
    this.buffers.delete(p.path); this.index.forget(p.path);
    return { ok: true, path: p.path, old_text: current.content, new_text: p.new_text };
  }
  /** The same acceptance as the plain write (re-read, compare, then write), with an atomic sealed write in place of a temp file and rename. */
  async #applySealed(p, current, owner, generation, writable) {
    const check = await this.read(p.path, true);
    if (check.revision !== p.old_hash || check.exists !== p.exists || check.editor_revision !== p.editor_revision ||
        (this.buffers.has(p.path) && this.buffers.get(p.path).content !== check.content)) throw new Error('Note changed during acceptance');
    if (generation !== this.generation) throw new Error('Vault session changed during acceptance');
    assertCurrent(this.vault, owner); writable();
    await this.vault.writeBytes(p.path, p.new_text);
    assertCurrent(this.vault, owner);
    this.undo.set(p.path, { ...current, new_hash: p.new_hash });
    this.buffers.delete(p.path); this.index.forget(p.path);
    return { ok: true, path: p.path, old_text: current.content, new_text: p.new_text };
  }
  async #applyMove(p, current, owner, generation, writable) {
    if (!current.exists || p.new_text !== current.content) throw new Error('A move must preserve the source text');
    await this.safe(p.move_to, true);
    const destination = await this.read(p.move_to, true);
    if (destination.exists || this.buffers.has(p.move_to)) throw new Error('The destination already exists');
    const guard = () => {
      assertCurrent(this.vault, owner); writable();
      if (generation !== this.generation) throw new Error('Vault session changed during acceptance');
    };
    const check = await this.read(p.path);
    if (check.revision !== current.revision || check.editor_revision !== current.editor_revision ||
        (this.buffers.has(p.path) && this.buffers.get(p.path).content !== check.content))
      return { ok: false, conflict: true, message: 'The source note changed. Request a fresh proposal.' };
    await this.vault.rename(p.path, p.move_to, { guard });
    this.undo.set(p.move_to, { ...current, moved_from: p.path, new_hash: p.new_hash });
    this.buffers.delete(p.path); this.index.forget(p.path); this.index.forget(p.move_to);
    return { ok: true, path: p.path, moved_to: p.move_to, old_text: current.content, new_text: current.content };
  }

  /*
   * A removal: the note is unlinked, and the text it held is kept in the undo entry, so the person can
   * put it back exactly as they can undo an accepted edit. The state the vault is left in hashes to
   * the empty note, which is what the undo verifies against — the same check an edit's acceptance makes.
   */
  async #applyRemove(p, current, owner, generation, originalWritable) {
    assertCurrent(this.vault, owner);
    const target = await this.safe(p.path);
    assertCurrent(this.vault, owner);
    const writable = writeGuard(this.vault, p.path, { metadata: true });
    const check = await this.read(p.path);
    if (check.revision !== current.revision || check.editor_revision !== current.editor_revision ||
        (this.buffers.has(p.path) && this.buffers.get(p.path).content !== check.content))
      return { ok: false, conflict: true, message: 'The note changed during removal' };
    if (generation !== this.generation) throw new Error('Vault session changed during acceptance');
    assertCurrent(this.vault, owner); originalWritable(); writable();
    await (this.vault.sealed ? this.vault.trash(p.path) : fs.unlink(target));
    assertCurrent(this.vault, owner);
    this.undo.set(p.path, { ...current, new_hash: hash(''), removed: true });
    this.buffers.delete(p.path); this.index.forget(p.path);
    return { ok: true, path: p.path, removed: true, deleted: true, old_text: current.content, new_text: '' };
  }

  /*
   * A note in a shared vault is live: others may be typing in it. The proposal's change (from
   * the text it was made against to its new text) is merged in, as a collaborator's would be,
   * instead of being refused because the note moved on.
   */
  async #applyLive(p, owner, generation) {
    if (hash(p.new_text) !== p.new_hash) throw new Error('Proposal content hash mismatch');
    const base = this.seen.get(p.old_hash);
    if (base === undefined) return { ok: false, conflict: true, message: 'The note changed. Request a fresh proposal.' };
    assertCurrent(this.vault, owner);
    if (generation !== this.generation) throw new Error('Vault session changed during acceptance');
    const merged = await this.live.merge(p.path, base, p.new_text);
    assertCurrent(this.vault, owner);
    this.undo.set(p.path, { path: p.path, content: base, exists: true, live: p.new_text, new_hash: hash(merged) });
    this.buffers.delete(p.path); this.index.forget(p.path);
    return { ok: true, live: true, path: p.path, old_text: base, new_text: merged };
  }

  async undoEdit(name) {
    const previous = this.undo.get(name);
    if (previous?.live !== undefined && this.live && await this.live.handles(name)) {
      // Undo in a live note: the assistant's change, reversed, merged over what is there now.
      const merged = await this.live.merge(name, previous.live, previous.content);
      this.undo.delete(name);
      return { ok: true, live: true, path: name, new_text: merged };
    }
    const owner = capture(this.vault);
    if (!previous) throw new Error('No assistant edit to undo');
    // Read tolerantly: undoing a removal asks about a note that is intentionally gone, and for an edit
    // whose note has since been deleted the hash check below is the honest answer, not an ENOENT.
    const current = await this.read(name, true);
    if (previous.moved_from) {
      const result = await this.apply({ path: name, move_to: previous.moved_from, exists: true,
        old_hash: previous.new_hash, editor_revision: current.editor_revision,
        new_text: previous.content, new_hash: previous.new_hash });
      if (result.ok) { this.undo.delete(name); this.undo.delete(previous.moved_from); }
      return result;
    }
    if (previous.removed) {
      // Putting a removed note back is an ordinary creation, made against the emptied note it left.
      if (current.exists) throw new Error('A note is there now; there is nothing to restore');
      const restored = await this.apply({ path: name, old_hash: current.revision, exists: false,
        editor_revision: null, new_text: previous.content, new_hash: hash(previous.content) });
      if (restored.ok) { this.undo.delete(name); restored.restored = true; }
      assertCurrent(this.vault, owner);
      return restored;
    }
    if (current.revision !== previous.new_hash || (this.buffers.has(name) && this.buffers.get(name).content !== current.content))
      throw new Error('Note changed since the accepted edit');
    const result = await this.apply({ path: name, old_hash: current.revision, exists: true,
      editor_revision: current.editor_revision, new_text: previous.content, new_hash: hash(previous.content) });
    assertCurrent(this.vault, owner);
    if (result.ok && !previous.exists) {
      const target = await this.safe(name); assertCurrent(this.vault, owner);
      this.vault.assertWritable(name, { metadata: true });
      await (this.vault.sealed ? this.vault.trash(name) : fs.unlink(target)); result.deleted = true;
    }
    if (result.ok) { this.undo.delete(name); this.buffers.delete(name); this.index.forget(name); }
    return result;
  }
  async handle(name, args) {
    if (name === 'vault.read') return this.read(args.path, args.allow_missing);
    if (name === 'vault.workcopy') return require('./vaultWorkcopy').workcopy(this.vault, args);
    if (name === 'vault.apply') return this.apply(args);
    if (name === 'vault.properties') {
      // The values a property already has across the vault, most used first: a skill's tag vocabulary.
      const { values } = await this.index.properties();
      return { values: (values[args.key] || []).map(String) };
    }
    if (name === 'vault.links') {
      // The vault's own link graph around one note. scoped to the visible notes the index holds, so
      // a path the model invented (a document, a hidden file, a symlink out of the vault) is refused
      // rather than answered with an empty graph that reads as "nothing links here".
      await this.safe(args.path);
      return this.index.links(args.path, args.limit);
    }
    if (name === 'vault.list' || name === 'vault.grep') {
      await this.index.build();                       // the file list, kept current by the index
      // Notes and the vault's documents together: the assistant reads both, so it can find both.
      // grep stays over notes — a PDF's lines are the ones `read` gave it, not the file's.
      const paths = [];
      for (const rel of this.index.files.keys()) {
        try { await this.safe(rel, false, { documents: true }); paths.push(rel); } catch { /* outside scope or inactive skill */ }
      }
      const notes = paths.filter(rel => /\.(md|markdown)$/i.test(rel));
      if (name === 'vault.list' && args.stat) {
        // Every file with its modification time: what the engine's search index is kept current by.
        const listed = paths.map(path => ({ path, mtime: Math.floor(this.index.files.get(path).mtimeMs) }));
        return { total: listed.length, notes: listed };
      }
      return name === 'vault.list' ? nav.list(paths, args)
        : nav.grep(notes, rel => this.vault.resolve(rel), { ...args, maxBytes: NOTE_LIMIT, root: this.vault.root, sealed: this.vault.sealed ? this.vault : null });
    }
    if (name === 'vault.search') {
      // Passages, not notes: the part of a note that answers (search.js rankPassages).
      const hits = await this.index.searchPassages(args.query, Math.min(args.limit || 8, 32));
      const output = [];
      for (const hit of hits) {
        let note; try { note = await this.read(hit.path); } catch { continue; }   // one unreadable note costs its hit
        if (!note.content.includes(hit.text)) continue;                          // changed since it was ranked
        output.push({ ...hit, revision: note.revision });
      }
      return output;
    }
    throw new Error('Unsupported host operation: ' + name);
  }
}
module.exports = { VaultHost, hash, NOTE_LIMIT };
