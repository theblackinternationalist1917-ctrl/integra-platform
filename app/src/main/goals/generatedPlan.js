'use strict';
const { newId } = require('./store');
const { canvasSnapshot, saveGenerated, editCanvas } = require('./canvasPlanning');
// Both the Goals wizard and the assistant persist the planner's checked tree here.
const day = date => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;

function generatedPlan(made, request, options = {}, start = new Date()) {
  const text = (value, max) => {
    if (typeof value !== 'string' || value.length > max) throw new Error('Invalid plan text');
    return value;
  };
  if (!made || !Array.isArray(made.branches) || !made.branches.length || made.branches.length > 12)
    throw new Error('The plan needs 1 to 12 branches');
  let count = 0;
  const positions = {}, usedIds = new Set();
  const identity = (g) => {
    // An engine plan arrives with host-assigned ids; keep them so a later partial update can name the
    // same node. A missing, malformed or duplicated id falls back to a fresh one.
    const id = /^[a-z0-9]{4,16}$/.test(g && g.id || '') && !usedIds.has(g.id) ? g.id : newId();
    usedIds.add(id);
    const p = g.position;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) <= 100000 && Math.abs(p.y) <= 100000) positions[id] = { x: p.x, y: p.y };
    return id;
  };
  const node = (g, depth = 1) => {
    if (++count > 500 || depth > 3 || !g || !Array.isArray(g.children) || g.children.length > 12
      || !Number.isInteger(g.offset_days) || g.offset_days < 0 || g.offset_days > 3650
      || !['task','milestone','problems'].includes(g.kind)) throw new Error('Invalid plan goal');
    const title = text(g.title, 120); if (!title.trim()) throw new Error('Every goal needs a title');
    if (!Array.isArray(g.sources) || g.sources.length > 40 || !g.sources.every(s => typeof s === 'string' && s.length <= 200))
      throw new Error('Invalid goal sources');
    const due = new Date(start); due.setDate(due.getDate() + g.offset_days);
    return { id: identity(g), title, detail: text(g.detail, 600), kind: options.plannerOnly && g.kind === 'problems' ? 'task' : g.kind, due: day(due), sources: g.sources,
      children: g.children.map(child => node(child, depth + 1)) };
  };
  const title = text(made.title, 120); if (!title.trim()) throw new Error('The plan needs a title');
  return { title, summary: text(made.summary, 600), mode: 'ai', request: text(request, 8000),
    canvas: { positions, links: [] }, offline: options.offline === true, points: options.points !== false, passMark: options.passMark,
    children: made.branches.map(b => {
      if (!b || !Array.isArray(b.goals) || !b.goals.length || b.goals.length > 20) throw new Error('Invalid plan branch');
      return { id: identity(b), title: text(b.title, 120), detail: text(b.summary, 400), ...(options.plannerOnly ? { kind: 'frame' } : {}), ordered: !options.plannerOnly, children: b.goals.map(g => node(g)) };
    }) };
}

function nodesOf(children, out = []) {
  for (const node of children || []) { out.push(node); nodesOf(node.children, out); }
  return out;
}
const asDay = ms => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null);
// A branch groups goals; it is not one itself, so counting starts below it.
function goalsOf(plan) {
  const out = [];
  for (const branch of plan.children || []) {
    if (branch.children?.length) nodesOf(branch.children, out); else out.push(branch);
  }
  return out;
}

/** One plan as the assistant sees it: what it is, and how far along. */
function planRow(plan) {
  const nodes = goalsOf(plan);
  const open = nodes.filter(node => node.status === 'open' && node.due).map(node => String(node.due)).sort();
  return { plan: plan.id, title: plan.title, summary: plan.summary,
    created: asDay(plan.created), updated: asDay(plan.updated),
    branches: (plan.children || []).map(branch => branch.title),
    goals: nodes.length, done: nodes.filter(node => node.status === 'done').length,
    failed: nodes.filter(node => node.status === 'failed').length,
    problem_sets: nodes.filter(node => node.kind === 'problems').length,
    ...(open.length ? { next_due: open[0] } : {}), ...(plan.shared ? { shared: true } : {}) };
}

/** One plan in full: settings, then the tree, each goal with its date and status. */
async function planDetail(plan) {
  const { derive } = await import('../../renderer/js/goalsModel.js');
  const derived = derive(plan);
  const goal = (node, index, parentId) => ({ id: node.id, title: node.title, kind: node.kind, due: node.due || null,
    status: node.status || 'open', ordered: node.ordered === true, sequence_index: index, parent_id: parentId,
    locked: derived.get(node.id)?.locked === true, ...(node.detail ? { detail: String(node.detail).slice(0, 300) } : {}),
    ...(node.sources?.length ? { sources: node.sources.slice(0, 10) } : {}),
    ...(node.attempts?.length ? { attempts: node.attempts.length } : {}),
    ...(node.children?.length ? { children: node.children.map((n, i) => goal(n, i, node.id)) } : {}) });
  return { ...planRow(plan), request: plan.request, points: plan.points !== false,
    canvas_revision: plan.updated, canvas: await canvasSnapshot(plan),
    passMark: plan.passMark ?? null, sources: (plan.sources || []).map(source => source.name),
    branches: (plan.children || []).map((branch, index) => ({ id: branch.id, title: branch.title, detail: branch.detail,
      kind: branch.kind || 'task', due: branch.due || null, status: branch.status || 'open',
      ordered: branch.ordered === true, sequence_index: index, parent_id: null, locked: false,
      goals: (branch.children || []).map((n, i) => goal(n, i, branch.id)) })) };
}

function assistantPlans({ store, changed = () => {} }) {
  return { 'goals.create': async (input, guard = () => {}) => {
    const plan = generatedPlan(input.plan, input.request);
    const sources = input.sources || [];
    if (!Array.isArray(sources) || sources.length > 40 || sources.some(s => !s || typeof s.name !== 'string'
      || s.name.length > 200 || typeof s.text !== 'string') || sources.reduce((n,s) => n + s.text.length, 0) > 120000)
      throw new Error('Invalid plan material');
    await store.load(); guard();
    const saved = await saveGenerated(store, plan, guard);
    await store.update(saved.id, p => { p.sources = sources.map(s => ({ name: s.name, chars: s.text.length })); });
    if (sources.length) await store.saveMaterial(saved.id, sources);
    changed();
    return { id: saved.id, title: saved.title, branches: saved.children.length, canvas: await canvasSnapshot(saved) };
  },
  // The assistant could create a plan but never see one again: the plans live here, not in the vault,
  // so nothing it could read reached them. These two are read-only views of the same store the Goals
  // page shows, and they carry no more than the page does.
  'goals.list': async () => {
    await store.load();
    const plans = await store.list();
    return { plans: plans.map(planRow),
      ...(plans.length ? {} : { note: 'No plans are saved yet.' }) };
  },
  'goals.read': async (input = {}) => {
    await store.load();
    const wanted = typeof input.plan === 'string' ? input.plan.trim() : '';
    if (!wanted) return { error: 'Give the plan id from list_plans, or enough of its title' };
    const plans = await store.list();
    const exact = plans.find(plan => plan.id === wanted);
    const matches = exact ? [exact]
      : plans.filter(plan => plan.title.toLowerCase().includes(wanted.toLowerCase()));
    if (!matches.length) return { error: `No plan matches ${JSON.stringify(wanted)}; call list_plans for the ids` };
    if (matches.length > 1) return { error: 'More than one plan matches: '
      + matches.map(plan => `${plan.title} (${plan.id})`).join(', ') };
    return { plan: await planDetail(matches[0]) };
  },
  'goals.canvas': async (input, guard = () => {}) => {
    const result = await editCanvas(store, input, guard);
    changed();
    return result;
  } };
}
module.exports = { generatedPlan, assistantPlans };
