/* One optional disclosure in the existing status line; the task journal owns all state. */
const labels = { running: 'Working', completed: 'Complete', interrupted: 'Paused', incomplete: 'Needs attention',
  pending: 'Pending', blocked: 'Blocked', cancelled: 'Cancelled', failed: 'Failed', waiting_for_review: 'Review changes', budget_exhausted: 'Limit reached' };
const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; if (text) n.textContent = text; return n; };
export function assistantTasks(assistant) {
  let current = null, reading = 0;
  function render() {
    const t = current; if (!t?.root?.isConnected) return;
    const expanded = t.root.open;
    const rows = [...t.children.values()], running = rows.filter(c => c.state === 'running').length;
    const summary = el('summary', 'task-summary', `${labels[t.state] || t.state}${rows.length ? ` · ${running ? running + ` assignment${running === 1 ? '' : 's'} running` : rows.length + ` assignment${rows.length === 1 ? '' : 's'}`}` : ''}`);
    const body = el('div', 'task-work-body');
    if (t.objective) body.append(el('p', 'task-work-objective', t.objective));
    for (const step of t.plan || []) body.append(el('div', 'task-plan-step', `${labels[step.state] || step.state} · ${step.title}`));
    for (const child of rows) {
      const row = el('details', 'task-assignment');
      row.append(el('summary', '', `${labels[child.state] || child.state} · ${child.objective}`));
      if (child.result?.output) row.append(el('div', 'task-assignment-result', child.result.output));
      body.append(row);
    }
    const usage = t.usage || {};
    if (usage.requests) body.append(el('small', 'task-work-usage', `${usage.requests} requests · ${((usage.input_tokens || 0) + (usage.output_tokens || 0)).toLocaleString()} tokens`));
    if (t.state === 'budget_exhausted') {
      const more = el('button', 'task-cancel', `Allow ${t.request_chunk || 12} more requests`); more.type = 'button';
      more.onclick = async () => {
        more.disabled = true;
        try { await assistant.api.extendTask(t.id); await assistant.api.resumeTask(t.id); await assistant.send('Continue the saved task.'); }
        catch (error) { assistant.bubble('system', error.message); more.disabled = false; }
      }; body.append(more);
    }
    if (assistant.busy && t.state === 'running') {
      const stop = el('button', 'task-cancel', 'Cancel task'); stop.type = 'button';
      stop.onclick = () => assistant.api.cancel().catch(e => assistant.bubble('system', e.message)); body.append(stop);
    }
    t.root.replaceChildren(summary, body); t.root.open = expanded;
  }
  async function refresh() {
    const t = current, ticket = ++reading;
    if (!t?.id || !assistant.api.taskStatus) return;
    try {
      const saved = await assistant.api.taskStatus(t.id);
      if (ticket !== reading || current !== t || !saved) return;
      t.children = new Map(Object.entries(saved.children || {})); t.plan = saved.plan || []; t.request_chunk = saved.request_chunk; t.usage = saved.usage;
      if (!t.objective && saved.objective) t.objective = saved.objective;
      if (!assistant.busy) t.state = saved.state;
      render();
    } catch { /* The live event remains visible when the vault or engine goes away. */ }
  }
  function attach() {
    if (!current || current.root?.isConnected) return;
    const host = assistant.progress?.isConnected ? assistant.progress : assistant.bubble('system', '');
    current.root = el('details', 'assistant-task-work');
    delete host.dataset.loading; host.removeAttribute('aria-label');
    host.replaceChildren(current.root);
    current.root.addEventListener('toggle', () => { if (current?.root.open) refresh(); });
  }
  return {
    open(task) {
      if (!task) return;
      current = { ...task, children: new Map(Object.entries(task.children || {})), root: null };
      attach(); render();
    },
    event(event) {
      if (event.type === 'reset' && !event.reconnect) { current = null; reading++; }
      if (event.type === 'turn_started') current = { id: event.task_id, objective: assistant.lastSent || event.message, state: 'running', children: new Map(), root: null };
      if (event.type === 'task_progress' && event.phase === 'plan' && current?.id === event.task_id) {
        current.plan = event.steps; attach(); render(); return;
      }
      if (event.type === 'task_progress' && current?.id === event.task_id) {
        current.children.set(event.child_id, { objective: event.objective, state: event.state });
        attach(); render(); if (event.state !== 'running') refresh();
      }
      if (event.type === 'done' && current?.root && event.task_id === current.id) {
        current.state = event.task_state || event.status;
        // The assistant updates the status text on completion; put its disclosure back in place.
        if (!current.root.isConnected && assistant.progress?.isConnected) assistant.progress.replaceChildren(current.root);
        render(); refresh();
      }
    },
  };
}
