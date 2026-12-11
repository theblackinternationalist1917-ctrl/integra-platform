'use strict';
const crypto = require('node:crypto');
const digest = text => crypto.createHash('sha256').update(text).digest('hex');
function positive(value, label, integer = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1e9 || integer && !Number.isInteger(value))
    throw new Error(`${label} must be a positive ${integer ? 'whole number' : 'number'}`);
  return value;
}
function options(input, vault) {
  const dependencies = input.dependencies ?? [];
  if (!Array.isArray(dependencies) || dependencies.length > 12 || dependencies.some(p => typeof p !== 'string' || !p.trim()))
    throw new Error('Choose up to 12 source note paths');
  for (const p of dependencies) { vault.resolve(p); if (!/\.md$/i.test(p)) throw new Error('Scheduled dependencies must be Markdown notes'); }
  const priority = input.priority ?? 0;
  if (!Number.isInteger(priority) || priority < -10 || priority > 10) throw new Error('Priority must be a whole number from −10 to 10');
  const budget = { max_requests: 8, max_tokens: 32000, ...(input.budget || {}) };
  for (const [k, v] of Object.entries(budget)) {
    if (!['max_requests', 'max_tokens', 'max_usd'].includes(k)) throw new Error('Unknown task budget');
    positive(v, k, k !== 'max_usd');
  }
  const periodBudget = input.periodBudget || null;
  if (periodBudget) {
    if (!['day', 'week'].includes(periodBudget.window) || !Object.hasOwn(periodBudget, 'tokens') && !Object.hasOwn(periodBudget, 'usd'))
      throw new Error('A period budget needs a daily or weekly token or dollar limit');
    for (const [k, v] of Object.entries(periodBudget)) {
      if (k === 'window') continue;
      if (!['tokens', 'usd'].includes(k)) throw new Error('Unknown period budget');
      positive(v, k, k === 'tokens');
    }
  }
  return { dependencies: [...new Set(dependencies)], priority, budget, periodBudget };
}
async function inputs(task, read, guard) {
  const out = { '@definition': digest(JSON.stringify([task.prompt, task.saveTo, task.dependencies || []])) };
  for (const p of task.dependencies || []) {
    const note = await read(p); guard();
    if (!note.exists || note.editor_revision && note.editor_revision !== note.revision)
      throw new Error(`Save the source note before running: ${p}`);
    out[p] = note.revision || digest(note.content);
  }
  return out;
}
function turnBudget(task, lease) {
  const budget = { max_requests: 8, max_tokens: 32000, ...task.budget };
  for (const [key, value] of Object.entries(lease?.remaining || {})) {
    const name = key === 'tokens' ? 'max_tokens' : 'max_usd';
    budget[name] = Math.min(budget[name] ?? Infinity, value);
  }
  return budget;
}
module.exports = { options, inputs, turnBudget, digest };
