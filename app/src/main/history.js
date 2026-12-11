'use strict';
/*
 * The two histories: what you changed, and what the assistant did.
 *
 *   edits   Every save of a note, grouped into sessions — the saves of one note within ten
 *           minutes of each other are one entry, with the text before the first and after the
 *           last — and the file operations: created, renamed, moved, duplicated, trashed. Any
 *           version can be viewed as a diff and restored.
 *   ai      Every assistant turn, asked or scheduled: the request, the answer, the notes it
 *           read, the tools it used, the edits it proposed and the ones that were applied.
 *
 * Kept per vault in the app's own folder (Application Support/Integra/history/…), never in the
 * vault: a history of a vault's edits written into the vault would edit the vault. Note text
 * is stored once per distinct version, named by its hash, so a hundred saves of an unchanged
 * paragraph cost nothing. Each log keeps its newest 3,000 entries.
 */
const fsSync = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const appFiles = require('./appFiles');

const SESSION_MS = 10 * 60000;
/** Turns recorded before conversations had ids: one engine session's run of turns, this close together, is one chat. */
const LEGACY_GAP_MS = 6 * 3600000;
const isTurn = (e) => e.kind === 'chat'; // scheduled runs are listed on their own, not as chats

/**
 * Each turn's chat: the conversation id it was asked in (engineIpc.js), or for one recorded before
 * those existed, `g:<first turn's id>` for its run of turns in one engine session. Log order, oldest first.
 */
function chatKeys(log) {
  const keys = new Map();
  let prev = null;
  for (const e of log) {
    if (!isTurn(e)) continue;
    if (e.chat) keys.set(e, e.chat);
    else {
      const same = prev && !prev.chat && prev.engine_generation === e.engine_generation && prev.vault_generation === e.vault_generation
        && e.start - (prev.end || prev.start) < LEGACY_GAP_MS;
      keys.set(e, same ? keys.get(prev) : `g:${e.id}`);
    }
    prev = e;
  }
  return keys;
}
const KEEP = 3000;
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
const lines = (text) => (text ? text.split('\n') : []);

/** Lines added and removed between two texts, by counting (cheap; the diff is drawn later). */
function delta(before, after) {
  const count = new Map();
  for (const l of lines(before)) count.set(l, (count.get(l) || 0) + 1);
  let added = 0;
  for (const l of lines(after)) {
    const n = count.get(l) || 0;
    if (n) count.set(l, n - 1); else added += 1;
  }
  let removed = 0;
  for (const n of count.values()) removed += n;
  return { added, removed };
}

class History {
  /** @param {string} base the app's data folder; `root()` the open vault's path, or null. */
  constructor(base, root, notify = () => {}, identity = () => root()) {
    this.base = base;
    this.root = root;
    this.notify = notify;
    this.loaded = null;
    this.logs = { edits: [], ai: [] };
    this.saving = null;
    this.turn = null;
    this.identity = identity;
    this.contexts = new Map();
    this.live = new Set(); // contexts loaded, for writing them out at quit
    this.events = Promise.resolve();
  }

  dir() {
    const root = this.root();
    return root ? path.join(this.base, 'history', hash(root)) : null;
  }

  async context(owner = { root: this.root(), generation: this.identity() }) {
    if (!owner.root) return null;
    const dir = path.join(this.base, 'history', hash(owner.root));
    if (!this.contexts.has(dir)) {
      this.contexts.set(dir, (async () => {
        const ctx = { dir, logs: { edits: [], ai: [] }, timers: {}, dirty: {}, writes: Promise.resolve(), turn: null, owner };
        // A log that cannot be read is kept aside (jsonFile.js), never written over with an empty one.
        for (const kind of ['edits', 'ai']) ctx.logs[kind] = await appFiles.readJson(path.join(dir, `${kind}.json`), () => [], { valid: Array.isArray }).catch(() => []);
        this.live.add(ctx);
        this.prune(ctx).catch(() => {});
        return ctx;
      })());
    }
    const ctx = await this.contexts.get(dir);
    if (owner.root === this.root() && owner.generation === this.identity() && ctx.turn && ctx.turn.vault_generation !== owner.generation) {
      ctx.turn.end = Date.now(); ctx.turn.status = 'reset'; ctx.logs.ai.push(ctx.turn); ctx.turn = null; this.persist('ai', ctx);
    }
    if (owner.root === this.root() && owner.generation === this.identity()) {
      this.loaded = dir; this.logs = ctx.logs; this.turn = ctx.turn;
    }
    return ctx;
  }

  async load() {
    const owner = { root: this.root(), generation: this.identity() };
    const ctx = await this.context(owner);
    return Boolean(ctx && owner.root === this.root() && owner.generation === this.identity());
  }

  /**
   * Drop stored versions no entry points at any more — the logs keep their newest 3,000
   * entries, and without this the versions of the ones let go would stay on disk for ever.
   * Only files over a day old, so a version written a moment ago is never caught mid-save.
   */
  async prune(ctx = null) {
    ctx ||= await this.context();
    if (!ctx) return;
    const dir = path.join(ctx.dir, 'snaps');
    const used = new Set();
    for (const e of [...ctx.logs.edits, ...ctx.logs.ai]) {
      for (const id of [e.before, e.after]) if (id) used.add(id);
      for (const a of e.applied || []) { used.add(a.before); used.add(a.after); }
    }
    const old = Date.now() - 86400000;
    for (const name of await appFiles.list(dir).catch(() => [])) {
      if (used.has(name.replace(/\.md$/, ''))) continue;
      const file = path.join(dir, name);
      if ((await appFiles.modified(file) ?? Date.now()) < old) await appFiles.remove(file).catch(() => {});
    }
  }

  /** Written a moment later, not on every save: typing saves every second. */
  persist(kind, ctx) {
    // The closure owns both the directory and log object. Another vault cannot replace either.
    clearTimeout(ctx.timers[kind]);
    ctx.dirty[kind] = true;
    ctx.timers[kind] = setTimeout(() => {
      ctx.dirty[kind] = false;
      ctx.logs[kind].splice(0, Math.max(0, ctx.logs[kind].length - KEEP));
      const log = ctx.logs[kind];
      const data = JSON.stringify(log), file = path.join(ctx.dir, `${kind}.json`);
      ctx.writes = ctx.writes.catch(() => {}).then(() => appFiles.writeText(file, data));
      ctx.writes.catch(() => {});
    }, 800);
    this.notify(kind);
  }

  /**
   * Quitting: what is still waiting for its timer is written now, before the process goes — with a
   * turn still running recorded as interrupted, so the question asked is not lost with it.
   */
  flushSync() {
    if (appFiles.sealing()) return; // sealed logs are written by flush(), which quitting waits for
    for (const ctx of this.live) {
      if (ctx.turn) { ctx.logs.ai.push({ ...ctx.turn, end: Date.now(), status: 'interrupted' }); ctx.turn = null; ctx.dirty.ai = true; }
      for (const kind of ['edits', 'ai']) {
        if (!ctx.dirty[kind]) continue;
        clearTimeout(ctx.timers[kind]); ctx.dirty[kind] = false;
        ctx.logs[kind].splice(0, Math.max(0, ctx.logs[kind].length - KEEP));
        const file = path.join(ctx.dir, `${kind}.json`), temp = `${file}.${crypto.randomUUID()}.tmp`;
        try {
          fsSync.mkdirSync(ctx.dir, { recursive: true, mode: 0o700 });
          fsSync.writeFileSync(temp, JSON.stringify(ctx.logs[kind]), { flag: 'wx', mode: 0o600 });
          fsSync.renameSync(temp, file);
        } catch { fsSync.rmSync(temp, { force: true }); }
      }
    }
  }

  /** Whether a log is still waiting for its timer. */
  pending() { return [...this.live].some((ctx) => ctx.turn || ctx.dirty.edits || ctx.dirty.ai); }

  /** Quitting with sealed logs: the same as flushSync, awaited. */
  async flush() {
    for (const ctx of this.live) {
      if (ctx.turn) { ctx.logs.ai.push({ ...ctx.turn, end: Date.now(), status: 'interrupted' }); ctx.turn = null; ctx.dirty.ai = true; }
      for (const kind of ['edits', 'ai']) {
        if (!ctx.dirty[kind]) continue;
        clearTimeout(ctx.timers[kind]); ctx.dirty[kind] = false;
        ctx.logs[kind].splice(0, Math.max(0, ctx.logs[kind].length - KEEP));
        ctx.writes = ctx.writes.catch(() => {}).then(() => appFiles.writeText(path.join(ctx.dir, `${kind}.json`), JSON.stringify(ctx.logs[kind])));
      }
      await ctx.writes.catch(() => {});
    }
  }

  async snap(text, ctx) {
    const id = hash(text);
    const file = path.join(ctx.dir, 'snaps', `${id}.md`);
    if (await appFiles.readText(file) === undefined) await appFiles.writeText(file, text);
    return id;
  }

  async snapshot(id) {
    if (!/^[0-9a-f]{32}$/.test(id)) return null;
    const owner = { root: this.root(), generation: this.identity() }, ctx = await this.context(owner);
    if (!ctx || owner.root !== this.root() || owner.generation !== this.identity()) return null;
    const text = await appFiles.readText(path.join(ctx.dir, 'snaps', `${id}.md`)).catch(() => undefined) ?? null;
    return owner.root === this.root() && owner.generation === this.identity() ? text : null;
  }

  // --- edits -----------------------------------------------------------------------------------

  /** A note saved from `before` to `after`: joins the note's open session, or starts one. */
  async edit(relPath, before, after, owner) {
    if (before === after) return;
    const ctx = await this.context(owner); if (!ctx) return;
    const now = Date.now();
    const log = ctx.logs.edits;
    const last = [...log].reverse().find((e) => e.kind === 'edit' && e.path === relPath);
    const afterId = await this.snap(after, ctx);
    if (last && now - last.end < SESSION_MS && last === log[log.length - 1]) {
      last.end = now;
      last.after = afterId;
      last.saves += 1;
      Object.assign(last, delta((await appFiles.readText(path.join(ctx.dir, 'snaps', `${last.before}.md`)).catch(() => undefined)) ?? '', after));
    } else {
      log.push({ id: `e${now.toString(36)}${log.length}`, kind: 'edit', path: relPath, start: now, end: now,
        before: await this.snap(before, ctx), after: afterId, saves: 1, ...delta(before, after) });
    }
    this.persist('edits', ctx);
  }

  /**
   * A sync overtook the person's own text in a note (collab/supersede.js): `local` is what they had,
   * `current` what the note became. One entry per note per session, keeping the earliest text, so a
   * stretch of merging is one restore point rather than a stream of them.
   */
  async superseded(relPath, local, current, why, owner) {
    if (local === current) return;
    const ctx = await this.context(owner); if (!ctx) return;
    const now = Date.now(), log = ctx.logs.edits;
    const last = [...log].reverse().find((e) => e.kind === 'resync' && e.path === relPath);
    const afterId = await this.snap(current, ctx);
    if (last && now - last.end < SESSION_MS && last === log[log.length - 1]) {
      // A refused save is retried as the person keeps typing: its newest text is the complete one.
      if (why === 'refused' && last.why === 'refused') last.before = await this.snap(local, ctx);
      last.end = now; last.after = afterId; last.saves += 1; last.why = why;
      Object.assign(last, delta((await appFiles.readText(path.join(ctx.dir, 'snaps', `${last.before}.md`)).catch(() => undefined)) ?? '', current));
    } else {
      log.push({ id: `r${now.toString(36)}${log.length}`, kind: 'resync', path: relPath, start: now, end: now, why,
        before: await this.snap(local, ctx), after: afterId, saves: 1, ...delta(local, current) });
    }
    this.persist('edits', ctx);
  }

  /** A file operation: `create`, `rename`, `move`, `duplicate`, `trash`, `mkdir`, `import`. */
  async file(kind, detail, content, owner) {
    const ctx = await this.context(owner); if (!ctx) return;
    const now = Date.now();
    const entry = { id: `f${now.toString(36)}${ctx.logs.edits.length}`, kind, start: now, end: now, ...detail };
    // A trashed note keeps its last text here, so it can be brought back without the Trash.
    if (typeof content === 'string') entry.before = await this.snap(content, ctx);
    ctx.logs.edits.push(entry);
    this.persist('edits', ctx);
  }

  // --- the assistant ---------------------------------------------------------------------------

  /** Called with every assistant event (engineIpc's subscribe). */
  event(e) {
    const owner = { root: e.vault_root || this.root(), generation: e.vault_generation ?? this.identity() };
    const run = () => this.recordEvent(e, owner);
    this.events = this.events.catch(() => {}).then(run);
    return this.events;
  }

  async recordEvent(e, owner) {
    if (e.type === 'reset') {
      for (const pending of this.contexts.values()) {
        const ctx = await pending;
        if (ctx.turn) { ctx.turn.end = Date.now(); ctx.turn.status = 'reset'; ctx.logs.ai.push(ctx.turn); ctx.turn = null; this.persist('ai', ctx); }
      }
      this.turn = null; return;
    }
    const ctx = await this.context(owner); if (!ctx) return;
    if (e.type === 'turn_started' || e.type === 'scheduled') {
      ctx.turn = { id: `a${Date.now().toString(36)}`, start: Date.now(), kind: e.type === 'scheduled' ? 'scheduled' : 'chat',
        task: e.task || null, taskId: e.taskId || null, prompt: e.message, chat: typeof e.chat === 'string' ? e.chat : null, note: e.note || null, answer: '', sources: [], tools: [],
        proposals: [], applied: [], completions: [], diagnostics: [], accounting: [], toolCount: 0, permissions: e.permissions || 'unknown', status: 'running', engine_generation: e.engine_generation, vault_generation: owner.generation };
      if (ctx.dir === this.loaded) this.turn = ctx.turn;
      return;
    }
    const t = ctx.turn;
    if (t && (t.engine_generation !== e.engine_generation || t.vault_generation !== owner.generation)) return;
    if (t && e.turn_id) { if (t.turn_id && t.turn_id !== e.turn_id) return; t.turn_id = e.turn_id; }
    if (!t) {
      // Outside a turn an edit is either a proposal accepted after its turn ended — it joins
      // the turn that proposed it — or the undo of one, which is an entry of its own.
      if (e.type !== 'applied' || !e.ok) return;
      const change = { path: e.path, deleted: Boolean(e.deleted), before: await this.snap(e.old_text || '', ctx), after: await this.snap(e.new_text || '', ctx) };
      const owner = !e.undo && [...ctx.logs.ai].reverse().slice(0, 50).find((x) => x.proposals?.some((p) => p.path === e.path));
      if (owner) owner.applied.push(change);
      else ctx.logs.ai.push({ id: `a${Date.now().toString(36)}`, start: Date.now(), end: Date.now(), kind: e.undo ? 'undo' : 'edit',
        prompt: `${e.undo ? 'Undid the change to' : 'Changed'} ${e.path}`, applied: [change], proposals: [], sources: [], tools: [], status: 'done' });
      this.persist('ai', ctx);
      return;
    }
    if (e.type === 'completion' && t.completions.length < 100) t.completions.push({
      finish_reason: e.finish_reason || null, has_text: Boolean(e.has_text), tool_calls: e.tool_calls || 0, output_tokens: e.output_tokens || 0 });
    if (e.type === 'answer') { t.answer = e.text || ''; t.sources = (e.sources || []).map((s) => s.path).filter(Boolean); }
    if (e.type === 'tool' && e.status === 'started' && e.name) {
      t.toolCount = (t.toolCount || 0) + 1;
      if (t.tools.length < 200) t.tools.push(e.name);
    }
    if (e.type === 'accounting' && (t.accounting ||= []).length < 200) {
      const row = {};
      for (const key of ['source', 'model', 'ok', 'input_tokens', 'output_tokens', 'cached_input_tokens', 'latency_ms', 'usd', 'http_status', 'error_type'])
        if (e[key] !== undefined) row[key] = e[key];
      t.accounting.push(row);
    }
    if ((e.type === 'error' || e.action === 'request_context' || e.action === 'compact_context' || e.mechanism === 'provider_retry')
        && (t.diagnostics ||= []).length < 200) {
      const row = { type: e.type };
      for (const key of ['action', 'mechanism', 'message', 'error_type', 'message_chars', 'tool_schema_chars', 'input_char_budget',
        'output_token_budget', 'source', 'chars', 'messages', 'retry', 'status'])
        if (e[key] !== undefined) row[key] = e[key];
      t.diagnostics.push(row);
    }
    if (e.type === 'proposal' && e.proposal) t.proposals.push({ path: e.proposal.path, reason: e.proposal.reason });
    if (e.type === 'applied' && e.ok) {
      t.applied.push({ path: e.path, deleted: Boolean(e.deleted), before: await this.snap(e.old_text || '', ctx), after: await this.snap(e.new_text || '', ctx) });
    }
    if (e.type === 'done' || e.type === 'unavailable' || e.type === 'reset') {
      t.end = Date.now();
      if (e.totals) t.totals = e.totals;
      t.status = e.type === 'done' ? (e.status || 'done') : e.type;
      ctx.logs.ai.push(t);
      ctx.turn = null; if (ctx.dir === this.loaded) this.turn = null;
      this.persist('ai', ctx);
    }
  }

  /** Add to a scheduled task's latest run — the note its answer was saved to. */
  async noteTask(taskId, detail, owner) {
    await this.events;
    const ctx = await this.context(owner); if (!ctx) return;
    const entry = [...ctx.logs.ai].reverse().find((x) => x.taskId === taskId);
    if (entry) { Object.assign(entry, detail); this.persist('ai', ctx); }
  }

  async list(kind, { path: only } = {}) {
    if (!(await this.load())) return [];
    const log = this.logs[kind] || [];
    const hit = (e) => !only || e.path === only || e.from === only || e.to === only
      || e.applied?.some((a) => a.path === only) || e.sources?.includes(only);
    const keys = kind === 'ai' ? chatKeys(log) : null;
    return log.filter(hit).slice(-800).reverse().map((e) => (keys?.has(e) ? { ...e, chatKey: keys.get(e) } : e));
  }

  /** One chat's turns, oldest first (`key` as `list('ai')` gives it), for carrying it on. */
  async conversation(key) {
    if (!(await this.load())) return [];
    const keys = chatKeys(this.logs.ai);
    return this.logs.ai.filter((e) => keys.get(e) === key);
  }
}

module.exports = { History, delta, chatKeys };
