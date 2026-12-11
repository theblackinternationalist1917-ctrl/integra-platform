'use strict';
const path = require('node:path');
// Called inside GoalStore's mutation queue. Receipt and plan share one durable file.
async function install(store, key, input, guard, cleanPlan, publicPlan) {
  const plans = await store.load();
  const existing = [...plans.values()].find(p => p.planningCheckpoint === key);
  if (existing) return publicPlan(existing);
  const plan = cleanPlan(input, null); plan.planningCheckpoint = key;
  guard(); plans.set(plan.id, plan);
  try { await store.write(path.join(store.dir, 'plans', `${plan.id}.json`), plan); }
  catch (e) { if (plans.get(plan.id) === plan) plans.delete(plan.id); throw e; }
  return publicPlan(plan);
}
module.exports = { install };
