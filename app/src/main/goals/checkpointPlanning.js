'use strict';
const { generatedPlan } = require('./generatedPlan');
const { saveGenerated } = require('./canvasPlanning');
const { capture, assertCurrent } = require('../vaultBoundary');
const { isoDay } = require('./ai');
const LONG = { timeout: 5 * 60000 };
function checkpointPlanning({ engine, store, ai, vault, jobs = engine.planning }) {
  const active = new Set();
  // `owner` is the vault the material was read from, captured before the first await: a draft
  // started in one vault must never be dispatched under another's session because the person
  // switched vaults while the durable draft write was in flight. A fresh resume captures here.
  async function execute(id, progress = () => {}, owner = vault.isOpen ? capture(vault) : null) {
    if (active.has(id)) throw new Error('That draft is already running');
    active.add(id);
    try {
      const record = await jobs.read(id);
      if (!record) throw new Error('That saved draft no longer exists');
      if (record.meta.planId) {
        const plan = (await store.list()).find(p => p.id === record.meta.planId);
        if (!plan) throw new Error('The plan made from this draft was deleted');
        return { plan, coverage: record.state?.result?.coverage || null };
      }
      // Connect/reconnect before capturing the generation; a legitimate engine restart changes it.
      await engine.request('goals.checkpoint', { checkpoint_id: id }, LONG);
      if (owner) assertCurrent(vault, owner);
      const epoch = engine.generation;
      const guard = () => { if (owner) assertCurrent(vault, owner); if (epoch !== engine.generation) throw new Error('Assistant session changed; resume the saved draft'); };
      const reply = await engine.request(record.state ? 'goals.resume' : 'goals.staged',
        { ...(record.state ? {} : record.meta.input), checkpoint_id: id }, LONG);
      guard();
      const accepted = await jobs.read(id), input = accepted.state.inputs, options = accepted.meta.options;
      const start = new Date(input.today + 'T12:00:00');
      if (!Number.isFinite(start.getTime())) throw new Error('The draft has an invalid start date');
      const made = generatedPlan(reply.plan, input.request, options, start);
      const saved = await saveGenerated({ save: plan => store.installCheckpoint(id, plan, guard) }, made, guard);
      guard();
      await store.update(saved.id, plan => { guard(); if (!plan.sources.length) plan.sources = input.sources.map(s => ({ name: s.name, chars: s.text.length })); });
      if (input.sources.length && !(await store.material(saved.id)).length) { guard(); await store.saveMaterial(saved.id, input.sources); }
      if (options.offline) await ai.writeAhead(saved.id, progress, guard);
      guard(); await jobs.receipt(id, saved.id);
      return { plan: (await store.list()).find(p => p.id === saved.id), coverage: reply.coverage };
    } finally { active.delete(id); }
  }
  return {
    async start(input, progress) {
      const owner = vault.isOpen ? capture(vault) : null;
      const request = String(input?.request || '').trim();
      if (!request || request.length > 8000) throw new Error('Say what you want to achieve in at most 8,000 characters');
      const sources = await ai.material(input.sources, owner);
      if (owner) assertCurrent(vault, owner);
      const options = { offline: input.problemSets === true && input.offline === true, points: input.points !== false, passMark: input.passMark, ...(input.plannerOnly === true ? { plannerOnly: true } : {}) };
      const id = await jobs.begin({ request, sources, today: isoDay(new Date()), horizon_days: Math.min(3650, Math.max(1, Number.parseInt(input.horizon, 10) || 90)), problem_sets: input.problemSets === true }, options);
      if (owner) assertCurrent(vault, owner);   // the durable create awaits: revalidate before dispatch
      return execute(id, progress, owner);
    },
    resume: execute,
    list: () => jobs.list(active),
    async remove(id) { if (active.has(id)) throw new Error('Wait for this draft to stop before discarding it'); await jobs.remove(id); },
  };
}
module.exports = { checkpointPlanning };
