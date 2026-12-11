'use strict';
/*
 * The planner's AI: a plan written from what someone wants and the material they give it, and
 * problem sets written and graded against that material. Each is one request to the engine
 * (`goals.plan`, `goals.problems`, `goals.grade` — integra_runtime/goals.py), which checks the
 * model's reply before it arrives here.
 *
 * Choice and numeric answers are graded here, by comparison, so a model is asked only about the
 * answers that need reading. A set's key stays in this process until an attempt is submitted.
 */
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { walk, newId } = require('./store');
const { CATALOG } = require('../localModels');
const { capture, assertCurrent } = require('../vaultBoundary');
const { generatedPlan } = require('./generatedPlan');
const { saveGenerated } = require('./canvasPlanning');

const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/;
const LONG = { timeout: 5 * 60000 };
/** What Integra can grade by itself: an offline plan's sets have no short answers. */
const OFFLINE_TYPES = ['choice', 'numeric'];
const MAX_SOURCE = 400000;
const CONVERTIBLE = /\.(docx?|rtfd?|odt|html?|webarchive)$/i;

const pad = (n) => String(n).padStart(2, '0');
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** A typed number: `12`, `-0.5`, `1,200`, `3/4`, `40%`. */
function numberOf(value) {
  const s = String(value ?? '').trim().replace(/,/g, '');
  const fraction = /^(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(s);
  if (fraction) return Number(fraction[2]) ? Number(fraction[1]) / Number(fraction[2]) : NaN;
  const percent = /^(-?\d+(?:\.\d+)?)\s*%$/.exec(s);
  if (percent) return Number(percent[1]);
  return s === '' ? NaN : Number(s);
}

/** Whether an answer is right, for the kinds a comparison can settle; `null` for `short`. */
function check(problem, response) {
  // `Number('')` is 0, so an unanswered question would match a key of 0: blank is never right.
  if (problem.type === 'choice') return String(response ?? '').trim() !== '' && Number(response) === problem.answer;
  if (problem.type === 'numeric') {
    const n = numberOf(response);
    return Number.isFinite(n) && Math.abs(n - problem.answer) <= problem.tolerance + 1e-9 * Math.max(1, Math.abs(problem.answer));
  }
  return null;
}

/** An attempt's score with its disputed questions left out of both sides. */
function score(attempt, passMark) {
  const counted = attempt.problems.filter((p) => !attempt.disputes.includes(p.id));
  const right = counted.filter((p) => attempt.results[p.id]?.correct).length;
  const total = counted.length;
  return { score: right, total, pass: total > 0 && (right / total) * 100 >= passMark };
}

function goalsAi({ engine, store, vault }) {
  async function available() {
    const { settings = {} } = await engine.settings();
    // A downloaded model on this computer: ready when its file is.
    if (settings.provider === 'local') {
      const entry = CATALOG.find((m) => m.id === settings.model);
      return engine.localModels?.pathOf(settings.model) ? { ok: true, model: `${entry?.name || settings.model} (on this computer)` }
        : { ok: false, reason: 'The chosen local model is not downloaded. Download it in Settings → AI → Local models.' };
    }
    // Apple Intelligence, when it takes Goals and is ready: the engine's own pipeline for it.
    if (settings.apple_goals && engine.apple) {
      const apple = await engine.apple().catch(() => null);
      if (apple?.available) return { ok: true, model: 'Apple Intelligence (on this computer)' };
    }
    if (!settings.model) return { ok: false, reason: 'No AI provider is set up. Choose one in Settings → AI.' };
    if (LOCAL.test(settings.base_url || '')) return { ok: true, model: settings.model };
    const name = settings.key_env || 'OPENCODE_GO_API_KEY';
    try {
      const reply = await engine.credentials('credentials.status', { names: [name] });
      return reply.credentials?.[name] ? { ok: true, model: settings.model }
        : { ok: false, reason: `${settings.model} needs a key. Add one in Settings → AI.` };
    } catch (e) { return { ok: false, reason: e.message }; }
  }

  /** The page's chosen material as text: vault notes read here, files already read by the page. */
  async function material(list, owner) {
    const out = [];
    for (const item of (Array.isArray(list) ? list : []).slice(0, 40)) {
      if (item?.kind === 'note' && typeof item.path === 'string') {
        if (owner) assertCurrent(vault, owner);
        const note = await vault.read(item.path);
        if (owner) assertCurrent(vault, owner);
        out.push({
          name: path.basename(item.path).replace(/\.(md|markdown|txt)$/i, ''),
          text: note.content.slice(0, MAX_SOURCE),
          path: item.path,
          ...(Number.isFinite(note.mtimeMs) ? { revision: `mtime:${note.mtimeMs}` } : {}),
        });
      } else if (item?.kind === 'text' && typeof item.text === 'string' && item.text.trim()) {
        out.push({ name: String(item.name || `Source ${out.length + 1}`).slice(0, 200), text: item.text.slice(0, MAX_SOURCE) });
      }
    }
    return out;
  }

  async function plan(input, progress = () => {}) {
    const request = String(input?.request || '').trim();
    if (!request) throw new Error('Say what you want to achieve');
    const owner = vault.isOpen ? capture(vault) : null, epoch = engine.generation;
    const sources = await material(input.sources, owner);
    if (owner) assertCurrent(vault, owner);
    if (epoch !== engine.generation) throw new Error('Assistant session changed');
    const horizon = Math.min(3650, Math.max(1, Number.parseInt(input.horizon, 10) || 90));
    const reply = await engine.request('goals.plan', {
      request, sources, today: isoDay(new Date()), horizon_days: horizon, problem_sets: input.problemSets === true,
    }, LONG);
    if (owner) assertCurrent(vault, owner);
    if (epoch !== engine.generation) throw new Error('Assistant session changed');
    const offline = input.problemSets === true && input.offline === true;
    const saved = await saveGenerated(store, generatedPlan(reply.plan, request, { offline, points: input.points, passMark: input.passMark, plannerOnly: input.plannerOnly === true }));
    await store.update(saved.id, (p) => { p.sources = sources.map((s) => ({ name: s.name, chars: s.text.length })); });
    if (sources.length) await store.saveMaterial(saved.id, sources);
    if (offline) await writeAhead(saved.id, progress);
    return (await store.list()).find((p) => p.id === saved.id);
  }

  /**
   * An offline plan: every problem set written now, with a spare for a retake, so none of it needs
   * AI again. Three goals at a time; a set that fails to come back is left to be written later.
   */
  async function writeAhead(planId, progress, guard = () => {}) {
    const plan = await store.raw(planId);
    const goals = [...walk(plan.children)].map((hit) => hit.node).filter((n) => n.kind === 'problems' && (!n.set || !n.spare));
    let done = 0;
    const say = () => progress(`Writing problem sets for offline use — ${done} of ${goals.length}`);
    say();
    const queue = [...goals];
    const worker = async () => {
      for (let goal = queue.shift(); goal; goal = queue.shift()) {
        try {
          guard();
          const before = goal.set?.id;
          const first = goal.set?.problems || await write(plan, goal, { types: OFFLINE_TYPES });
          guard();
          const spare = goal.spare?.problems || await write(plan, goal, { types: OFFLINE_TYPES, avoid: first.map((p) => p.prompt) }).catch(() => null);
          guard();
          const firstId = before || newId();
          await store.update(planId, (p) => {
            guard(); const node = find(p, goal.id);
            if (node.kind !== 'problems') return;
            node.set ||= { id: firstId, created: Date.now(), difficulty: 'standard', problems: first };
            if (!node.spare && spare && node.set.id === firstId) node.spare = { id: newId(), created: Date.now(), difficulty: 'standard', problems: spare };
          });
        } catch { /* written on demand later, when AI is at hand */ }
        done += 1;
        say();
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  }

  const find = (plan, nodeId) => {
    for (const { node } of walk(plan.children)) if (node.id === nodeId) return node;
    throw new Error('That goal no longer exists');
  };

  /** One set's questions for a goal, from its plan's material and any notes attached to it. */
  async function write(plan, goal, { count = 6, difficulty = 'standard', types, avoid } = {}) {
    const all = await store.material(plan.id);
    const chosen = goal.sources.length ? all.filter((s) => goal.sources.includes(s.name)) : all;
    // Notes attached to the goal itself, when they are in the vault that is open.
    const attached = vault.isOpen ? await material((goal.materials || [])
      .filter((m) => m.vault === vault.root && /\.(md|markdown|txt)$/i.test(m.path)).map((m) => ({ kind: 'note', path: m.path }))).catch(() => []) : [];
    const reply = await engine.request('goals.problems', {
      goal: { title: goal.title, detail: goal.detail }, sources: [...attached, ...(chosen.length ? chosen : all)],
      count: Math.min(20, Math.max(1, Number.parseInt(count, 10) || 6)),
      difficulty: ['gentle', 'standard', 'hard'].includes(difficulty) ? difficulty : 'standard',
      ...(types ? { types } : {}), ...(avoid?.length ? { avoid } : {}),
    }, LONG);
    return reply.problems;
  }

  /** A fresh set for a goal — the first, or a retake after a failed attempt. A spare written ahead
      (offline plans) is used first, with no AI; an offline plan's new sets keep to gradable types. */
  async function problems(planId, nodeId, options = {}) {
    const plan = await store.raw(planId);
    if (plan.mode !== 'ai') throw new Error('Problem sets belong to plans drafted with AI');
    const goal = find(plan, nodeId);
    if (goal.status === 'done') throw new Error('This goal is already complete');
    if (goal.spare && !goal.set) {
      await store.update(planId, (p) => { const node = find(p, nodeId); node.set = node.spare; node.spare = null; });
      return (await store.list()).find((p) => p.id === planId);
    }
    const seen = goal.attempts.flatMap((a) => (a.problems || []).map((q) => q.prompt));
    const made = await write(plan, goal, { ...options, ...(plan.offline ? { types: OFFLINE_TYPES, avoid: seen } : {}) });
    await store.update(planId, (p) => {
      const node = find(p, nodeId);
      node.kind = 'problems';
      node.set = { id: newId(), created: Date.now(), difficulty: options.difficulty || 'standard', problems: made };
    });
    return (await store.list()).find((p) => p.id === planId);
  }

  async function submit(planId, nodeId, answers = {}) {
    const plan = await store.raw(planId);
    const set = find(plan, nodeId).set;
    if (!set) throw new Error('There is no problem set to submit');
    const results = {};
    const reading = [];
    for (const p of set.problems) {
      const response = answers[p.id] ?? '';
      const right = check(p, response);
      if (right === null) {
        if (String(response).trim()) reading.push(p);
        else results[p.id] = { correct: false, feedback: 'No answer given.' };
      } else results[p.id] = { correct: right, feedback: '' };
    }
    if (reading.length) {
      const graded = await engine.request('goals.grade', { items: reading.map((p) => (
        { prompt: p.prompt, rubric: p.rubric, answer: p.answer, response: String(answers[p.id]).slice(0, 4000) })) }, LONG);
      reading.forEach((p, i) => { results[p.id] = graded.results[i]; });
    }
    const attempt = { id: newId(), at: Date.now(), problems: set.problems, answers, results, disputes: [] };
    Object.assign(attempt, score(attempt, plan.passMark));
    await store.update(planId, (p) => {
      const node = find(p, nodeId);
      node.attempts.push(attempt);
      node.set = null;
      node.status = attempt.pass ? 'done' : 'failed';
      node.completedAt = attempt.pass ? attempt.at : null;
    });
    return { plan: (await store.list()).find((p) => p.id === planId), attempt };
  }

  /** "The key is wrong": the question leaves the score, which may turn a fail into a pass. */
  async function dispute(planId, nodeId, attemptId, questionId) {
    let attempt = null;
    await store.update(planId, (p) => {
      const node = find(p, nodeId);
      attempt = node.attempts.find((a) => a.id === attemptId);
      if (!attempt || attempt.missed) throw new Error('That attempt cannot be disputed');
      if (attempt.results[questionId]?.correct !== false) throw new Error('Only a question marked wrong can be disputed');
      if (!attempt.disputes.includes(questionId)) attempt.disputes.push(questionId);
      Object.assign(attempt, score(attempt, p.passMark));
      if (attempt.pass && node.status !== 'done') { node.status = 'done'; node.completedAt = Date.now(); }
    });
    return { plan: (await store.list()).find((p) => p.id === planId), attempt };
  }

  return { available, plan, problems, submit, dispute, material, writeAhead };
}

/** Word, RTF, HTML and the like as plain text: macOS's own `textutil`; elsewhere officeConvert.js. */
async function convert(name, bytes) {
  if (process.platform !== 'darwin') return require('../officeConvert').convert(name, bytes);
  if (!CONVERTIBLE.test(name || '')) throw new Error(`${name} is not a kind of file Integra can read`);
  if (!bytes || bytes.byteLength > 25 * 1024 * 1024) throw new Error(`${name} is larger than 25 MB`);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-goals-'));
  try {
    const file = path.join(dir, `source${path.extname(name).toLowerCase()}`);
    await fs.writeFile(file, Buffer.from(bytes));
    return await new Promise((resolve, reject) => {
      execFile('/usr/bin/textutil', ['-convert', 'txt', '-stdout', file], { maxBuffer: 64 * 1024 * 1024, timeout: 30000 },
        (error, stdout) => (error ? reject(new Error(`${name} could not be read`)) : resolve(stdout.slice(0, MAX_SOURCE))));
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

module.exports = { goalsAi, convert, check, score, numberOf, isoDay };
