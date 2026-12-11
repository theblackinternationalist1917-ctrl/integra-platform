import { el } from './explorerItems.js';
import { choose } from './settingRows.js';
import { noteChoices } from './noteChoices.js';

export function scheduledControls(task, field, vault) {
  const box = el('details'); box.append(el('summary', null, 'Sources, priority and spending limits'));
  const sources = noteChoices(vault, task.dependencies || [], { multiple: true, label: 'Notes it reads' });
  box.append(sources.element);
  const number = (label, value, integer = true) => {
    const input = el('input'); input.type = 'number'; input.min = '0'; input.step = integer ? '1' : '0.001';
    input.value = value ?? ''; input.setAttribute('aria-label', label); box.append(field(label, input)); return input;
  };
  const priorities = [[-5, 'Low'], [0, 'Normal'], [5, 'High']];
  if (!priorities.some(([value]) => value === (task.priority || 0))) priorities.push([task.priority, `Saved priority (${task.priority})`]);
  const priority = choose(priorities.map(([value, label]) => [String(value), label]), String(task.priority || 0), () => {});
  box.append(field('Priority', priority));
  const SIZES = [['small', 'Light — quick answers', 4, 16000], ['standard', 'Standard', 8, 32000],
    ['large', 'Thorough — longer research', 16, 64000]];
  const savedRequests = task.budget?.max_requests ?? 8, savedTokens = task.budget?.max_tokens ?? 32000;
  const preset = SIZES.find(([, , r, t]) => r === savedRequests && t === savedTokens);
  const size = choose([...SIZES.map(([v, l]) => [v, l]), ['custom', 'Custom…']], preset ? preset[0] : 'custom', () => sync());
  box.append(field('How much work each run may do', size));
  const requests = number('Model requests per run', savedRequests);
  const tokens = number('Tokens per run', savedTokens);
  const usd = number('Dollars per run — optional', task.budget?.max_usd, false);
  const window = choose([['', 'No cap'], ['day', 'Per day'], ['week', 'Per week']],
    task.periodBudget ? task.periodBudget.window || 'day' : '', () => sync());
  box.append(field('Spending cap', window));
  const periodTokens = number('Tokens per period — optional', task.periodBudget?.tokens);
  const periodUsd = number('Dollars per period — optional', task.periodBudget?.usd, false);
  const show = (input, on) => { input.parentElement.hidden = !on; input.disabled = !on; };
  function sync() {
    const chosen = SIZES.find(([v]) => v === size.value);
    if (chosen) { requests.value = chosen[2]; tokens.value = chosen[3]; }
    show(requests, !chosen); show(tokens, !chosen);
    show(periodTokens, !!window.value); show(periodUsd, !!window.value);
  }
  sync();
  box.append(el('p', 'tk-hint', 'Runs only while Integra has this vault open. Dollar limits need a priced model.'));
  return { element: box, value: () => ({ dependencies: sources.value(),
    priority: Number(priority.value), budget: { max_requests: Number(requests.value), max_tokens: Number(tokens.value), ...(usd.value ? { max_usd: Number(usd.value) } : {}) },
    periodBudget: window.value && (periodTokens.value || periodUsd.value) ? { window: window.value,
      ...(periodTokens.value ? { tokens: Number(periodTokens.value) } : {}), ...(periodUsd.value ? { usd: Number(periodUsd.value) } : {}) } : null }) };
}

export async function showScheduledRuns(task, api, container) {
  container.replaceChildren(el('p', null, 'Loading run history…'));
  try {
    const result = await api.tasks.runs(task.id);
    const entries = (result.runs || []).map(run => [run.run_id, run]).sort((a, b) => (b[1].started || 0) - (a[1].started || 0)).slice(0, 10);
    container.replaceChildren(el('strong', null, 'Recent runs'));
    for (const [id, run] of entries) {
      const row = el('details');
      const receipts = run.attempts_usage?.length ? run.attempts_usage.map(a => a.usage) : [run.usage];
      const sum = key => receipts.every(u => u && typeof u[key] === 'number' && Number.isFinite(u[key]) && u[key] >= 0) ? receipts.reduce((n, u) => n + u[key], 0) : null;
      const usage = { tokens: sum('tokens'), usd: sum('usd') };
      row.append(el('summary', null, `${run.state} · ${new Date(run.started * 1000).toLocaleString()} · ${run.attempts} attempt(s)`),
        el('p', null, id), el('p', null, run.reason || 'No stop reason'),
        el('p', null, usage ? `${usage.tokens ?? 'Unknown'} tokens · ${usage.usd == null ? 'cost unknown' : '$' + usage.usd}` : 'Usage unmeasured'),
        el('p', null, `Saved outputs: ${(run.outputs || []).join(', ') || 'none'}`),
        el('p', null, `Checkpoints: ${(run.checkpoints || []).map(c => c.stage).join(' → ') || 'none'}`));
      container.append(row);
    }
    if (!entries.length) container.append(el('p', null, 'No recorded runs.'));
  } catch (e) { container.replaceChildren(el('p', null, String(e.message))); }
}
