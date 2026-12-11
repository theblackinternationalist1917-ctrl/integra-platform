'use strict';
/*
 * A plan as one file someone else can import (`.integraplan`), and the import of one.
 *
 * A package carries what the plan is: its goals and their descriptions, dates as days from the
 * start (the importer's start is the day they import it), problem sets with their answers, the
 * source text it was written from, and copies of the files attached to its goals. It carries
 * nothing of what the sender did with it: no progress, attempts, notes, original request, or
 * paths on their Mac (only file names).
 *
 * Answers travel because a set taken without AI has to be graded by comparison, as an offline
 * plan's are. On import they go where every key goes (store.js): into this process, never the
 * page, until an attempt is submitted. Every set the sender was ever given is usable, since the
 * recipient has seen none of them: the unanswered one, the spare, then the ones attempted.
 *
 * A package is someone else's file, so the import reads it as hostile. Its size is bounded before
 * and after unzipping; every field is rebuilt from its type and limits, never copied across; file
 * names are reduced to a plain name in a folder this import creates, and only notes, PDFs, images,
 * audio and video are written — nothing macOS would run when a material is clicked. Paths in a
 * package are never read: a material is only ever a file this import wrote.
 */
const zlib = require('node:zlib');
const fs = require('node:fs/promises');
const path = require('node:path');
const { contained } = require('../vaultBoundary');
const { walk, newId } = require('./store');

const FORMAT = 'integra.plan';
const VERSION = 2;
const EXT = 'integraplan';
const MB = 1024 * 1024;
const LIMITS = {
  packed: 80 * MB, unpacked: 160 * MB, file: 25 * MB, files: 50, filesBytes: 100 * MB,
  goals: 1000, depth: 8, top: 60, children: 200, sources: 40, sourceChars: 400000, problems: 20, days: 3650,
};
/** The kinds of file a package may carry: read, looked at or listened to — never run. */
const SHAREABLE = /\.(md|markdown|txt|pdf|png|jpe?g|gif|webp|mp3|m4a|wav|mp4|m4v|mov)$/i;
const KINDS = ['task', 'milestone', 'problems', 'frame'];
const TYPES = ['choice', 'numeric', 'short'];
const DUE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const str = (value, limit) => (typeof value === 'string' ? value.slice(0, limit) : '');
const list = (value, limit) => (Array.isArray(value) ? value.slice(0, limit) : []);
const pad = (n) => String(n).padStart(2, '0');
/** A local calendar day as a whole number, so offsets ignore clocks and daylight saving. */
const dayNumber = (y, m, d) => Math.round(Date.UTC(y, m - 1, d) / 86400000);
const dayOf = (ms) => { const t = new Date(ms); return dayNumber(t.getFullYear(), t.getMonth() + 1, t.getDate()); };
const isoOf = (day) => { const t = new Date(day * 86400000); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`; };

/** A name that can only ever be a file in the folder it is written to, or null. */
function safeName(value) {
  const name = str(value, 400).normalize('NFC').replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069/\\:]/g, '').replace(/^[.\s]+/, '').trim();
  if (!name || name.length > 120 || !SHAREABLE.test(name)) return null;
  return name;
}

/** A plan title as a folder or file name. */
const titleName = (title) => str(title, 200).replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, ' ').replace(/^[.\s]+/, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Shared plan';

/** One problem with its answer, rebuilt from its type; null if it cannot be graded as it stands. */
function cleanProblem(p, n, offline) {
  if (!p || typeof p !== 'object' || !TYPES.includes(p.type) || (offline && p.type === 'short')) return null;
  const prompt = str(p.prompt, 3000).trim();
  if (!prompt) return null;
  const out = { id: `q${n}`, type: p.type, prompt, explanation: str(p.explanation, 1200), source_quote: str(p.source_quote, 400) };
  if (p.type === 'choice') {
    const choices = list(p.choices, 6).map((c) => str(c, 500)).filter(Boolean);
    if (choices.length < 2 || !Number.isInteger(p.answer) || p.answer < 0 || p.answer >= choices.length) return null;
    return Object.assign(out, { choices, answer: p.answer });
  }
  if (p.type === 'numeric') {
    if (typeof p.answer !== 'number' || !Number.isFinite(p.answer)) return null;
    const tolerance = typeof p.tolerance === 'number' && Number.isFinite(p.tolerance) ? Math.abs(p.tolerance) : 0;
    return Object.assign(out, { answer: p.answer, tolerance });
  }
  const answer = str(p.answer, 1000).trim();
  if (!answer) return null;
  return Object.assign(out, { answer, rubric: str(p.rubric, 1000) || answer });
}

/** A set's questions, cleaned; null unless at least one survives. */
function cleanSet(set, offline) {
  const problems = [];
  for (const p of list(set?.problems, LIMITS.problems)) {
    const clean = cleanProblem(p, problems.length + 1, offline);
    if (clean) problems.push(clean);
  }
  if (!problems.length) return null;
  return { difficulty: ['gentle', 'standard', 'hard'].includes(set.difficulty) ? set.difficulty : 'standard', problems };
}

// --- export ----------------------------------------------------------------------------------

/**
 * The package for a stored plan, and what it holds, for the sender to confirm before it is
 * written. `sources` is the plan's material (store.material); `vaults`, the vaults Integra knows —
 * a note is read only from one of them, whatever vault the page recorded. Nothing is written here.
 */
async function pack(plan, sources, { vaults = [] } = {}) {
  if (plan.overview?.kind === 'note') throw new Error('Resolve the Overview note before exporting');
  const offline = plan.offline === true;
  const nodes = [...walk(plan.children)].map((hit) => hit.node);
  // Days count from the plan's first day: the day it was made, or its earliest date if sooner.
  const days = nodes.map((n) => DUE.exec(n.due || '')).filter(Boolean).map((m) => dayNumber(+m[1], +m[2], +m[3]));
  const start = Math.min(dayOf(plan.created || Date.now()), ...days);
  const files = [];
  const skipped = [];
  const byPath = new Map();
  let bytes = 0;
  let sets = 0;

  async function attach(m) {
    const name = safeName(m.name || path.basename(m.path || ''));
    if (!name) { skipped.push({ name: m.name || m.path, why: 'not a kind of file Integra shares' }); return null; }
    if (!m.external && !vaults.includes(m.vault)) { skipped.push({ name, why: 'in a vault Integra no longer knows' }); return null; }
    const abs = m.external ? m.path : path.join(m.vault, m.path);
    if (byPath.has(abs)) return byPath.get(abs);
    let data;
    try {
      const file = m.external ? abs : contained(m.vault, m.path);
      const stat = await fs.stat(file);
      if (!stat.isFile()) throw new Error('not a file');
      if (stat.size > LIMITS.file) { skipped.push({ name, why: 'larger than 25 MB' }); return null; }
      if (files.length >= LIMITS.files || bytes + stat.size > LIMITS.filesBytes) { skipped.push({ name, why: 'over the 100 MB a plan can carry' }); return null; }
      data = await fs.readFile(m.external ? abs : contained(m.vault, m.path));
      if (data.length > LIMITS.file || bytes + data.length > LIMITS.filesBytes) throw new Error('File grew beyond export limits');
    } catch { skipped.push({ name, why: 'no longer where it was attached' }); return null; }
    bytes += data.length;
    files.push({ name, data: data.toString('base64') });
    byPath.set(abs, files.length - 1);
    return files.length - 1;
  }

  async function goal(node) {
    const due = DUE.exec(node.due || '');
    const out = {
      id: node.id,
      title: str(node.title, 200), detail: str(node.detail, 4000), kind: KINDS.includes(node.kind) ? node.kind : 'task',
      ordered: node.ordered === true, day: due ? dayNumber(+due[1], +due[2], +due[3]) - start : null, time: due?.[4] || null,
      sources: list(node.sources, 40).filter((s) => typeof s === 'string'), files: [], sets: [], children: [],
      references: [],
    };
    for (const m of list(node.materials, LIMITS.files)) {
      if (require('../boards/references').reference(m.path)) { out.references.push({ title: str(m.name, 200), reference: m.path }); continue; }
      const at = await attach(m);
      if (at !== null && !out.files.includes(at)) out.files.push(at);
    }
    if (out.kind === 'problems') {
      const seen = new Set();
      const given = [node.set, node.spare, ...[...(node.attempts || [])].reverse().filter((a) => !a.missed)];
      for (const set of given) {
        const clean = set && cleanSet(set, offline);
        const key = clean && clean.problems.map((p) => p.prompt).join('\n');
        if (!clean || seen.has(key) || out.sets.length >= 2) continue;
        seen.add(key);
        out.sets.push(clean);
      }
      sets += out.sets.length;
    }
    for (const child of node.children || []) out.children.push(await goal(child));
    return out;
  }

  const goals = [];
  for (const node of plan.children || []) goals.push(await goal(node));
  const material = list(sources, LIMITS.sources).filter((s) => typeof s?.text === 'string')
    .map((s) => ({ name: str(s.name, 200), text: s.text.slice(0, LIMITS.sourceChars) }));
  const pkg = {
    format: FORMAT, version: VERSION, exported: isoOf(dayOf(Date.now())),
    plan: {
      title: str(plan.title, 200), summary: str(plan.summary, 2000), ai: plan.mode === 'ai', offline,
      points: plan.points === true, passMark: plan.passMark, remind: plan.remind, goals, sources: material,
      ...(plan.overview ? { overview: { kind: 'inline', note: null, content: str(plan.overview.content, 100000) } } : {}),
      ...(plan.board ? { board: require('../boards/presentation').cleanBoard(plan.board, plan.children) } : {}),
    },
    files,
  };
  const summary = { title: pkg.plan.title, goals: nodes.length, sets, sources: material.map((s) => s.name),
    files: files.map((f) => f.name), skipped };
  return { pkg, summary };
}

/** The package as the bytes of a `.integraplan` file. */
const encode = (pkg) => zlib.gzipSync(Buffer.from(JSON.stringify(pkg)), { level: 9 });

// --- import ----------------------------------------------------------------------------------

/**
 * A package's bytes, checked and rebuilt. Throws a sentence for the person when the file is not
 * a plan, is damaged, is too large or comes from a newer Integra. `today` is a day number
 * (tests set it); dates count from it.
 */
function unpack(bytes, { today = dayOf(Date.now()) } = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length > LIMITS.packed) throw new Error('This file is larger than a shared plan can be');
  let raw;
  try { raw = JSON.parse(zlib.gunzipSync(bytes, { maxOutputLength: LIMITS.unpacked }).toString('utf8')); }
  catch (e) { throw new Error(e instanceof RangeError ? 'This file unpacks to more than a shared plan can hold' : 'This is not an Integra plan, or it is damaged'); }
  if (!raw || typeof raw !== 'object' || raw.format !== FORMAT || !raw.plan || typeof raw.plan !== 'object') throw new Error('This is not an Integra plan');
  if (!Number.isInteger(raw.version) || raw.version < 1) throw new Error('This plan file is damaged');
  if (raw.version > VERSION) throw new Error('This plan was shared from a newer Integra. Update Integra to import it.');
  const p = raw.plan;
  const offline = p.offline === true;

  const files = [];
  const skipped = [];
  const index = new Map(); // package index → files[] index
  let bytesIn = 0;
  list(raw.files, LIMITS.files).forEach((f, i) => {
    const name = safeName(f?.name);
    if (!name) { skipped.push({ name: str(f?.name, 120) || `File ${i + 1}`, why: 'not a note, PDF, image, audio or video' }); return; }
    const data = typeof f.data === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(f.data) ? Buffer.from(f.data, 'base64') : null;
    if (!data) { skipped.push({ name, why: 'damaged' }); return; }
    if (data.length > LIMITS.file || bytesIn + data.length > LIMITS.filesBytes) { skipped.push({ name, why: 'too large' }); return; }
    bytesIn += data.length;
    index.set(i, files.length);
    files.push({ name, data });
  });

  const extras = new Map(), remap = new Map(); // package content IDs never inherit live authority
  let count = 0;
  let sets = 0;
  function goal(g, depth) {
    if (!g || typeof g !== 'object' || depth > LIMITS.depth || count >= LIMITS.goals) return null;
    count += 1;
    const id = newId();
    if (typeof g.id === 'string' && /^[a-z0-9]{4,16}$/.test(g.id) && !remap.has(g.id)) remap.set(g.id, id);
    const kind = KINDS.includes(g.kind) ? g.kind : 'task';
    const day = Number.isInteger(g.day) && g.day >= 0 && g.day <= LIMITS.days ? g.day : null;
    const time = typeof g.time === 'string' && TIME.test(g.time) ? g.time : null;
    const goalSets = kind === 'problems' ? list(g.sets, 2).map((s) => cleanSet(s, offline)).filter(Boolean) : [];
    sets += goalSets.length;
    const own = [...new Set(list(g.files, LIMITS.files).filter((n) => index.has(n)).map((n) => index.get(n)))];
    const references = list(g.references, LIMITS.files).filter(r => require('../boards/references').reference(r?.reference)).map(r => ({ title: str(r.title, 200), reference: r.reference }));
    extras.set(id, { sets: goalSets, files: own, references });
    return {
      id, title: str(g.title, 200), detail: str(g.detail, 4000), kind, ordered: g.ordered === true,
      due: day === null ? null : isoOf(today + day) + (time ? `T${time}` : ''),
      sources: list(g.sources, 40).map((s) => str(s, 200)).filter(Boolean),
      children: list(g.children, LIMITS.children).map((c) => goal(c, depth + 1)).filter(Boolean),
    };
  }
  const children = list(p.goals, LIMITS.top).map((g) => goal(g, 0)).filter(Boolean);
  if (!children.length) throw new Error('This plan has no goals in it');
  const sources = list(p.sources, LIMITS.sources).filter((s) => typeof s?.text === 'string' && s.text.trim())
    .map((s, i) => ({ name: str(s.name, 200) || `Source ${i + 1}`, text: s.text.slice(0, LIMITS.sourceChars) }));
  const input = {
    title: str(p.title, 200), summary: str(p.summary, 2000), mode: p.ai === true ? 'ai' : 'manual', offline,
    points: p.points === true, passMark: Number.isInteger(p.passMark) ? p.passMark : 70,
    remind: Array.isArray(p.remind) ? p.remind.filter(Number.isInteger).slice(0, 6) : undefined, children,
  };
  if (p.overview) input.overview = { kind: 'inline', note: null, content: str(p.overview.content, 100000) };
  if (p.board) input.board = require('../boards/presentation').cleanBoard({
    positions: Object.fromEntries(Object.entries(p.board.positions || {}).filter(([id]) => remap.has(id)).map(([id, pos]) => [remap.get(id), pos])),
    links: list(p.board.links, 1000).filter(l => remap.has(l?.from) && remap.has(l?.to)).map(l => ({ from: remap.get(l.from), to: remap.get(l.to) })),
  }, children);
  return { input, extras, files, skipped, sources, summary: {
    title: input.title || 'Untitled plan', goals: count, sets, sources: sources.map((s) => s.name), files: files.map((f) => f.name), skipped,
  } };
}

const numbered = (name, n) => (n === 1 ? name : `${name} ${n}`);

/** A folder of the given name made fresh under `parent` — `Name`, `Name 2`, … — never an existing one. */
async function freshFolder(parent, name, guard = () => {}) {
  guard(parent, { create: true });
  await fs.mkdir(parent, { recursive: true });
  for (let n = 1; n <= 100; n += 1) {
    const dir = path.join(parent, numbered(name, n));
    guard(dir, { create: true });
    try { await fs.mkdir(dir); return dir; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  throw new Error(`There are already too many folders called “${name}”`);
}

/** The folder an import into `root` will make, to name in its confirmation. */
async function folderFor(root, title) {
  const name = titleName(title);
  for (let n = 1; n <= 100; n += 1) {
    if (!(await fs.lstat(path.join(root, numbered(name, n))).catch(() => null))) return numbered(name, n);
  }
  return name;
}

/**
 * An unpacked plan added to the store. Files go into a new folder named after the plan: in the
 * open vault (`vaultRoot`), where notes open in Integra and feed that goal's problem sets, or with
 * Integra's plans when no vault is open. Half an import is undone, not kept.
 */
async function install(store, unpacked, { vaultRoot = null, guard = () => {} } = {}) {
  const { input, extras, files, sources } = unpacked;
  const saved = await store.save(input);
  let folder = null;
  try {
    const written = [];
    if (files.length) {
      folder = vaultRoot ? await freshFolder(vaultRoot, titleName(input.title), guard) : await freshFolder(path.join(store.dir, 'files'), saved.id);
      const taken = new Set();
      for (const f of files) {
        const ext = path.extname(f.name);
        let name = f.name;
        for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${path.basename(f.name, ext)} ${n}${ext}`;
        taken.add(name.toLowerCase());
        const abs = path.join(folder, name);
        if (vaultRoot) guard(abs, { create: true });
        await fs.writeFile(abs, f.data, { flag: 'wx' });
        written.push(vaultRoot
          ? { path: path.relative(vaultRoot, abs).split(path.sep).join('/'), name, vault: vaultRoot }
          : { path: abs, name, external: true });
      }
    }
    await store.update(saved.id, (plan) => {
      plan.sources = sources.map((s) => ({ name: s.name, chars: s.text.length }));
      for (const { node } of walk(plan.children)) {
        const extra = extras.get(node.id);
        if (!extra) continue;
        node.materials = [...extra.files.map((i) => written[i]), ...(extra.references || []).map(r => ({ path: r.reference, name: r.title, vault: vaultRoot || '' }))];
        const [set, spare] = extra.sets.map((s) => ({ id: newId(), created: Date.now(), ...s }));
        node.set = set || null;
        node.spare = spare || null;
      }
    });
    if (sources.length) await store.saveMaterial(saved.id, sources);
  } catch (e) {
    await store.remove(saved.id).catch(() => {});
    if (folder) {
      try {
        if (vaultRoot) guard(folder, { tree: true, metadata: true });
        await fs.rm(folder, { recursive: true, force: true });
      } catch { /* A new policy may forbid cleanup; never bypass lockdown to roll back. */ }
    }
    throw e;
  }
  return { id: saved.id, folder };
}

module.exports = { pack, encode, unpack, install, folderFor, titleName, safeName, cleanProblem, EXT, FORMAT, VERSION, LIMITS, dayOf };
