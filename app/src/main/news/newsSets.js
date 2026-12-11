'use strict';
/*
 * Feed sets in the vault (plan 01 §5.2): find the notes that are sets, read and parse them, and edit them
 * with minimal line edits. A set is a note, so it rides the vault seam (encrypted with the vault), syncs in
 * shared vaults, and survives a hand edit: this reads whatever is there and reports lines it could not parse.
 */
const path = require('node:path');
const { capture, assertCurrent } = require('../vaultBoundary');
const { parse, isFeedSet } = require('./feedSetParse');
const write = require('./feedSetWrite');

const SETS_DIR = 'News';

/** A folder name with no separators, so a set title can never escape `News/`. */
function safeTitle(title) {
  const t = String(title ?? '').trim().slice(0, 80);
  if (!t) throw new Error('Name the feed set');
  return t.replace(/[\\/:*?"<>|]/g, ' ').trim() || 'Feeds';
}

/** The next free `News/<title>.md`, numbered when the name is taken. */
async function freePath(vault, title) {
  const base = `${SETS_DIR}/${safeTitle(title)}`;
  if (!(await vault.exists(`${base}.md`))) return `${base}.md`;
  for (let n = 2; n < 1000; n += 1) if (!(await vault.exists(`${base} ${n}.md`))) return `${base} ${n}.md`;
  throw new Error('Too many sets with that name');
}

/** The set at `rel`, parsed and shaped for the view. `read` supplies the note text. */
function shape(rel, content) {
  const parsed = parse(content);
  return {
    path: rel,
    title: parsed.title || rel.split('/').pop().replace(/\.md$/i, ''),
    refresh: parsed.refresh,
    sources: parsed.sources,
    pinned: parsed.pinned,
    faults: parsed.faults,
  };
}

/** → { list, create, read, addSources, addPin, removeSource, setSourceKey, renameSource } for the open vault. */
function newsSets({ vault, index }) {
  const open = () => { if (!vault.isOpen) throw new Error('Open a vault first'); };
  let pending = Promise.resolve();
  const serial = task => { const next = pending.then(task); pending = next.catch(() => {}); return next; };
  /** Reads a set, applies `edit` to its text, and writes it back only if it changed (and the vault did not). */
  function change(rel, edit) {
    open();
    const owner = capture(vault);
    return serial(async () => {
      assertCurrent(vault, owner);
      const note = await vault.read(rel);
      const content = edit(note.content);
      if (content !== note.content) await vault.write(rel, content, { guard: () => assertCurrent(vault, owner) });
      return shape(rel, content);
    });
  }

  return {
    /** Every feed-set note, in path order. */
    async list() {
      open();
      const paths = await index.filesWith('integra', 'feeds');
      const out = [];
      for (const rel of paths) {
        try { out.push(shape(rel, (await vault.read(rel)).content)); } catch { /* unreadable: the index lists it, the view skips it */ }
      }
      return out;
    },

    async create(title) {
      open();
      const owner = capture(vault);
      const rel = await freePath(vault, title);
      await vault.create(rel, write.newSet({ title }), { guard: () => assertCurrent(vault, owner) });
      return shape(rel, write.newSet({ title }));
    },

    following() {
      const owner = capture(vault);
      return serial(async () => {
        assertCurrent(vault, owner);
        const title = 'Following';
        const known = await index.filesWith('integra', 'feeds');
        const prior = known.find(rel => /^News\/Following(?: \d+)?\.md$/i.test(rel));
        if (prior) return prior;
        const rel = `${SETS_DIR}/${title}.md`;
        if (await vault.exists(rel) && isFeedSet((await vault.read(rel)).content)) return rel;
        const target = await freePath(vault, title);
        await vault.create(target, write.newSet({ title }), { guard: () => assertCurrent(vault, owner) });
        return target;
      });
    },

    async read(rel) {
      open();
      return shape(rel, (await vault.read(rel)).content);
    },

    /** Append source lines; dedupe by feed address so a re-add is a no-op. */
    addSources: (rel, sources) => change(rel, (content) => {
      const seen = new Map(parse(content).sources.map(s => [s.feed || s.url, s]));
      for (const s of sources) {
        const key = s.feed || s.url;
        if (!key) continue;
        if (seen.has(key)) {
          if (s.watch === 'page' && s.pattern && seen.get(key).watch === 'page') content = write.setSourceKey(content, key, 'pattern', s.pattern);
          continue;
        }
        seen.set(key, s);
        content = write.insert(content.split('\n'), '## Sources', write.sourceLine(s));
      }
      return content;
    }),
    addPin: (rel, pin) => change(rel, (content) => write.insert(content.split('\n'), '## Pinned links', write.pinLine(pin))),
    removeSource: (rel, url) => change(rel, (content) => write.removeSource(content, url)),
    setSourceKey: (rel, url, key, value) => change(rel, (content) => write.setSourceKey(content, url, key, value)),
    renameSource: (rel, url, title) => change(rel, (content) => write.renameSource(content, url, title)),
  };
}

module.exports = { newsSets, safeTitle, SETS_DIR };
