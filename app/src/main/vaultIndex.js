'use strict';
/**
 * The vault index: what points at what, and what vocabulary the vault already uses.
 *
 * Backlinks are the one thing that makes a vault more than a folder, and they are also the
 * first honest piece of retrieval. The naive version — scan every file whenever anything
 * asks — is what `search()` currently does, and it is the slowest thing in the app on a real
 * vault. So this reads a file once, keeps what it found, and re-reads only when that file's
 * mtime has moved.
 *
 * Because the read has already happened, everything else derived from a file's text belongs
 * here too rather than in a second pass. Frontmatter is the other thing worth knowing across
 * a whole vault: which property names are in use, and which values each of them takes. That
 * is what turns the properties card from a form into one that knows your vocabulary, and it
 * costs nothing on top of a scan that was happening anyway.
 *
 * It lives in the main process because that is where the filesystem is. The renderer asks a
 * question and gets an answer; it never learns that a scan happened.
 */

const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { indexText, score, excerpt, rankPassages } = require('./search');
const { DOCUMENT, Documents } = require('./pdfDocument');
// The pure link layer: parsing, keys, and the `vault.links` answer. Moved out by hand when this
// file crossed the 400-line ceiling, and re-exported below so existing imports keep working.
const { keyOf, linksIn, linksOf } = require('./vaultLinks');

/** The same sha256 the host ops use for a note's revision, so a citation names the text it was read from. */
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');

/*
 * The frontmatter parser is the renderer's, loaded here rather than reimplemented.
 *
 * It is a pure module with no DOM, and the alternative is two YAML readers that can disagree
 * about the same file — which is exactly the sort of difference that shows up as a property
 * the card can edit but the index cannot see. ESM from CommonJS, so it is a dynamic import,
 * done once and kept.
 */
let frontmatterModule = null;
async function frontmatter() {
  frontmatterModule ??= await import(
    pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', 'frontmatter.js')).href
  );
  return frontmatterModule;
}

/**
 * The frontmatter of a document as `[{ key, values }]`.
 *
 * Only list and scalar values are collected as *vocabulary*. A title is a property name
 * worth suggesting and not a value worth suggesting — every note's is different — so a
 * value is kept only when it is one of a small set the vault reuses, which in practice means
 * lists (tags, authors, status) and short scalars.
 */
async function propertiesIn(content) {
  const { parse, TYPES } = await frontmatter();
  const block = parse(content);
  if (!block) return [];
  return block.entries.map((entry) => ({
    key: entry.key,
    values:
      entry.type === TYPES.LIST ? entry.value.map(String)
      : entry.type === TYPES.TEXT && entry.value && String(entry.value).length <= VALUE_MAX
        ? [String(entry.value)]
        : [],
  }));
}

/** Longer than this is prose, and prose is not vocabulary. */
const VALUE_MAX = 40;

/** `notes/On the succession.md` -> `On the succession`; a document's name loses its extension too. */
function titleOf(relPath) {
  return relPath.split('/').pop().replace(/\.(md|markdown|txt|pdf)$/i, '');
}

class VaultIndex {
  constructor(vault, { extractPdf = null } = {}) {
    this.vault = vault;
    this.documents = new Documents({ extractPdf });
    this.files = new Map(); // relPath -> { mtimeMs, links: [...], terms, length }
    this.reverse = new Map(); // key -> [{ path, line, text, alias }]
    // Every note path the last walk listed, whether or not its text could be read. A note's
    // *identity* is a fact about the folder, not about the read: a link naming a name the vault
    // holds twice must come back with both candidates even when one of them could not be parsed,
    // or an unreadable note silently resolves the ambiguity to whichever twin happened to read.
    this.listed = new Set();
    this.building = null;
    this.generation = 0;
  }

  /** Forget everything (another vault). A build still running for the old one stops writing. */
  clear() {
    this.generation++;
    this.building = null;
    this.files.clear();
    this.documents.clear();
    this.reverse.clear();
    this.listed.clear();
  }

  /** One note changed: the next build re-reads just it, not the vault. */
  forget(relPath) {
    this.files.delete(relPath);
    this.documents.forget(relPath);
  }

  /** Start building now, in the background, so the first search or backlink does not wait. */
  warm() {
    this.build().catch(() => { /* the next caller builds again */ });
  }

  /**
   * Bring the index up to date.
   *
   * Concurrent callers share one build rather than each starting their own — opening a note
   * and asking for its backlinks happen together, and two scans of the same vault would be
   * one scan of wasted work.
   */
  async build() {
    if (!this.building) {
      const building = this.#build().finally(() => { if (this.building === building) this.building = null; });
      this.building = building;
    }
    return this.building;
  }

  async #build() {
    if (!this.vault.isOpen) return { files: 0, read: 0 };
    const generation = this.generation, vaultGeneration = this.vault.generation, root = this.vault.root;
    const current = () => generation === this.generation && vaultGeneration === this.vault.generation && root === this.vault.root;

    const listed = await this.#walk();
    if (!current()) return { files: 0, read: 0 };
    // The note *identities* this walk listed, recorded before any of them is read: what the folder
    // holds is a fact independent of whether a note's text could be parsed, and `vault.links`
    // resolves a link's candidates against this set, so an unreadable twin cannot silently resolve
    // the ambiguity it shares with a readable one.
    this.listed = new Set(listed.filter((node) => !node.document).map((node) => node.relPath));
    const seen = new Set();
    let read = 0;
    let changed = false;

    for (const { relPath, mtimeMs, document } of listed) {
      seen.add(relPath);
      const cached = this.files.get(relPath);
      // A document whose text could not be read is tried again: the page may not have been there yet.
      if (cached && cached.mtimeMs === mtimeMs && !cached.unread) continue;
      // A document is read through the page, not from disk: its text where the page gives one, its
      // name where it cannot — a scanned PDF's name is the one thing true of it.
      if (document) {
        const { text, unread } = await this.documents.entry(relPath, mtimeMs);
        if (!current()) return { files: 0, read };
        this.files.set(relPath, { mtimeMs, links: [], properties: [], document: true, unread,
          revision: hash(text ?? relPath), ...indexText(text ?? relPath) });
        changed = true;
        read += 1; continue;
      }
      try {
        const content = (await this.vault.readBytes(relPath)).toString('utf8');
        if (!current()) return { files: 0, read };
        const properties = await propertiesIn(content);
        if (!current()) return { files: 0, read };
        this.files.set(relPath, {
          mtimeMs,
          links: linksIn(content),
          properties,
          // The revision of the text this record's links were parsed from, so a link cited from
          // this note names the revision it was read at (what `vault.read` returns as `revision`).
          revision: hash(content),
          // Retrieval rides along on the read that has already happened. Term counts, not
          // the text: what is kept per note is proportional to its vocabulary, and the few
          // notes that actually come back are re-read for their excerpts.
          ...indexText(content),
        });
        changed = true;
        read += 1;
      } catch {
        // Unreadable or deleted between the walk and the read. Dropping it is right: a
        // stale entry would show a backlink from a file that is no longer there.
        if (this.files.delete(relPath)) changed = true;
      }
    }

    for (const relPath of [...this.files.keys()]) {
      if (!seen.has(relPath)) { this.files.delete(relPath); changed = true; }
    }

    if (changed) this.#reindex();
    return { files: this.files.size, read };
  }

  /** The reverse map, rebuilt from the per-file records. */
  #reindex() {
    this.reverse.clear();
    for (const [relPath, record] of this.files) {
      for (const link of record.links) {
        if (!link.key) continue;
        const list = this.reverse.get(link.key) ?? [];
        list.push({ path: relPath, line: link.line, text: link.text, alias: link.alias });
        this.reverse.set(link.key, list);
      }
    }
  }

  /** Every text file in the vault, with its mtime, and the documents beside it, marked. */
  async #walk(relDir = '', out = []) {
    const nodes = await this.vault.tree(relDir);
    for (const node of nodes) {
      if (node.kind === 'dir') await this.#walk(node.path, out);
      else if (node.editable) out.push({ relPath: node.path, mtimeMs: node.mtimeMs });
      else if (DOCUMENT.test(node.path)) out.push({ relPath: node.path, mtimeMs: node.mtimeMs, document: true });
    }
    return out;
  }

  /** A file's text — a note from disk, a document through the page (pdfDocument.js). */
  async #read(relPath) {
    if (DOCUMENT.test(relPath)) return this.documents.text(relPath);
    return (await this.vault.readBytes(relPath)).toString('utf8');
  }

  /**
   * Notes that link to `relPath`, newest mention first within each note.
   *
   * A note never lists itself: a note that links to itself is a real thing to write, and a
   * "linked from: this note" row is never the answer to "what points here".
   */
  async backlinks(relPath, resolveTarget) {
    await this.build();
    const key = keyOf(relPath);
    const hits = resolveTarget ? [...this.files].flatMap(([notePath, record]) => record.document ? [] : record.links
      .filter(link => resolveTarget(link.target, this.listed) === relPath)
      .map(link => ({ ...link, path: notePath }))) : this.reverse.get(key) ?? [];

    const grouped = new Map();
    for (const hit of hits) {
      if (hit.path === relPath) continue;
      const list = grouped.get(hit.path) ?? [];
      list.push({ line: hit.line, text: hit.text, alias: hit.alias });
      grouped.set(hit.path, list);
    }

    return [...grouped.entries()]
      .map(([notePath, mentions]) => ({ path: notePath, mentions }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  /**
   * The `vault.links` answer for one note: the [[wikilinks]] written in it, then the lines of other
   * notes that link to it. The rule — the key both sides agree on, fenced code skipped, a note never
   * listing itself, an ambiguous link refusing to resolve — is `linksOf` in vaultLinks.js, where the
   * reference host (`hostnav.links`) is mirrored. This reads the index's own records and hands them
   * over, so the answer costs no second scan of the vault.
   */
  async links(relPath, limit = 200) {
    await this.build();
    return linksOf(this.listed, this.files, relPath, limit);
  }

  /**
   * The vocabulary the vault already uses, most-used first.
   *
   * Frequency rather than alphabetical: the tag you reach for is the one you have reached
   * for before, and an A-to-Z list buries it under whatever happens to start with an `a`.
   *
   * @returns {{keys: string[], values: Record<string, string[]>}}
   */
  async properties() {
    await this.build();
    const keyCounts = new Map();
    const valueCounts = new Map(); // key -> Map(value -> count)

    for (const record of this.files.values()) {
      for (const { key, values } of record.properties ?? []) {
        keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1);
        const forKey = valueCounts.get(key) ?? new Map();
        for (const value of values) forKey.set(value, (forKey.get(value) ?? 0) + 1);
        valueCounts.set(key, forKey);
      }
    }

    const byCount = (a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]));
    return {
      keys: [...keyCounts.entries()].sort(byCount).map(([key]) => key),
      values: Object.fromEntries(
        [...valueCounts.entries()].map(([key, counts]) => [
          key,
          [...counts.entries()].sort(byCount).map(([value]) => value),
        ]),
      ),
    };
  }

  /**
   * The paths of notes whose frontmatter carries `key` with `value` (e.g. `integra: feeds`). The
   * feed-set view finds its notes this way, on the frontmatter the index has already parsed.
   */
  async filesWith(key, value) {
    await this.build();
    const out = [];
    for (const [relPath, record] of this.files) {
      if ((record.properties ?? []).some((p) => p.key === key && p.values.includes(value))) out.push(relPath);
    }
    return out.sort();
  }

  /**
   * The notes most worth offering for a question.
   *
   * Ranked here and excerpted here, so the renderer never reads a file to search. The score
   * is deliberately not returned: it is ours, and a number no policy produced has no place
   * in the state a policy reads.
   *
   * @returns {Promise<Array<{id, path, title, text}>>} the shape `project_vault_turn` wants
   */
  /**
   * The passages that best answer `query`: the best `pool` notes by the ranking below, split
   * into passages and ranked again (search.js `rankPassages`). What the assistant is shown is
   * then the part of a note that answers, not the note's densest 320 characters.
   */
  async searchPassages(query, limit = 8, { pool = 30 } = {}) {
    await this.build();
    const notes = score(query, this.files, { titleOf }).slice(0, pool);
    const candidates = [];
    for (const { path: relPath } of notes) {
      try { candidates.push({ path: relPath, content: await this.#read(relPath) }); }
      catch { /* vanished since the index was built, or a document that will not read */ }
    }
    const contents = new Map(candidates.map(c => [c.path, c.content]));
    return rankPassages(query, candidates, this.files, { titleOf, limit }).map(({ path: relPath, start, end }) => {
      const content = contents.get(relPath);
      const startLine = content.slice(0, start).split('\n').length;
      const text = content.slice(start, end);
      return { id: `${relPath}#${start}`, path: relPath, title: titleOf(relPath), text,
        start_line: startLine, end_line: startLine + text.split('\n').length - 1 };
    });
  }

  async search(query, limit = 8) {
    await this.build();
    const ranked = score(query, this.files, { titleOf: titleOf }).slice(0, limit);

    const hits = [];
    for (const { path: relPath, terms } of ranked) {
      let content = '';
      try {
        // Only the handful being returned are read, which is the whole difference from the
        // scan this replaces: that one opened every file in the vault, every time.
        content = await this.#read(relPath);
      } catch {
        continue; // vanished since the index was built, or a document that will not read
      }
      hits.push({
        id: relPath,
        path: relPath,
        title: titleOf(relPath),
        text: excerpt(content, terms),
      });
    }
    return hits;
  }

  /**
   * Links that resolve to nothing.
   *
   * Obsidian surfaces these too, and they are worth having for the same reason: an
   * unresolved link is almost always a typo or a note you meant to write, and both are
   * invisible until something lists them.
   */
  async unresolved() {
    await this.build();
    const known = new Set([...this.files.keys()].map(keyOf));
    const out = [];
    for (const [relPath, record] of this.files) {
      for (const link of record.links) {
        if (link.key && !known.has(link.key)) {
          out.push({ path: relPath, target: link.target, line: link.line });
        }
      }
    }
    return out;
  }
}

module.exports = { VaultIndex, linksIn, keyOf, propertiesIn };
