'use strict';
const { randomUUID } = require('node:crypto');
const { dialog } = require('electron');
const { capture, assertCurrent } = require('./vaultBoundary');
function registerTaskControls({ ipcMain, tasks, vault, clientRequest, reset, busy, select, emit }) {
  ipcMain.handle('assistant:taskStatus', async (_e, id) => {
    const owner = capture(vault), task = await tasks.read(owner.root, String(id));
    assertCurrent(vault, owner);
    return task ? { id: task.id, objective: task.objective, state: task.state, request_chunk: task.request_chunk, usage: task.usage, plan: task.plan || [], children: task.children || {} } : null;
  });
  ipcMain.handle('assistant:extendTask', async (_e, id) => {
    if (busy()) throw new Error('Wait for the current task to stop');
    const owner = capture(vault), task = await tasks.read(owner.root, String(id));
    if (!task || task.state !== 'budget_exhausted') throw new Error('This task has not reached a limit');
    if (Object.keys(task.budget || {}).some(k => k !== 'max_requests')) throw new Error('This task has a separate token or money limit');
    await tasks.journal(owner.root, String(id), { type: 'limits', budget: { max_requests: task.usage.requests + (task.request_chunk || 12) }, extend: true });
    assertCurrent(vault, owner); return true;
  });
  ipcMain.handle('assistant:resumeTask', async (_e, id) => {
    const owner = capture(vault), record = await tasks.read(owner.root, String(id));
    if (!record) throw new Error('Task not found');
    assertCurrent(vault, owner);
    if (record.criteria?.workflow_id) return { task: record, workflow_id: record.criteria.workflow_id };
    if (busy()) throw new Error('Stop the current turn first');
    await reset({ fresh: true }); assertCurrent(vault, owner);
    select(['completed', 'cancelled', 'failed'].includes(record.state) ? null : record.id);
    const result = await clientRequest('task.inspect', { task_id: record.id });
    emit({ type: 'task_opened', task: result.task, summary: result.summary });
    return result;
  });
  ipcMain.handle('assistant:cancelTask', async (_e, id) => {
    if (busy()) throw new Error('Stop the current turn first');
    const owner = capture(vault); await tasks.cancel(owner.root, String(id));
    await tasks.journal(owner.root, String(id), { type: 'state', state: 'cancelled' });
    return true;
  });
  ipcMain.handle('assistant:relocateTasks', async () => {
    if (busy()) throw new Error('Stop the current turn first');
    const owner = capture(vault);
    const fs = require('node:fs/promises'), path = require('node:path'), appFiles = require('./appFiles');
    const roots = new Set();
    for (const name of await appFiles.list(tasks.base)) {
      if (!name.endsWith('.json') || name === 'vault-identities.json') continue;
      const data = JSON.parse(await appFiles.readText(path.join(tasks.base, name)) || '{}');
      for (const t of Object.values(data.tasks || {})) if (t.vault_root) roots.add(t.vault_root);
    }
    const candidates = [];
    for (const root of roots) {
      try { await fs.stat(root); } catch (e) { if (e.code === 'ENOENT') candidates.push(root); }
    }
    if (!candidates.length) throw new Error('No previous vault location is missing. Renaming a vault on the same disk keeps its tasks automatically.');
    const choices = candidates.slice(0, 20);
    const { response } = await dialog.showMessageBox({ type: 'question',
      message: 'Which vault did you move here?',
      detail: 'Recover its assistant tasks from the previous location. Choose only the same vault you moved to this disk.',
      buttons: ['Cancel', ...choices], defaultId: 0, cancelId: 0 });
    if (response < 1 || response > choices.length) return false;
    assertCurrent(vault, owner); await tasks.relocate(owner.root, choices[response - 1]); return true;
  });
}
async function effect(tasks, root, kind, intent, dispatch) {
  const id = randomUUID(), assignment = randomUUID(), op = randomUUID();
  await tasks.journal(root, id, { type: 'begin', objective: kind, assignment });
  await tasks.journal(root, id, { type: 'intent', assignment, op_id: op, kind, intent });
  try {
    const result = await dispatch();
    await tasks.journal(root, id, { type: 'outcome', op_id: op, outcome: { status: 'applied', evidence: { id: result?.id } } });
    await tasks.journal(root, id, { type: 'state', assignment, state: 'completed' });
    return result;
  } catch (error) {
    await tasks.journal(root, id, { type: 'outcome', op_id: op, outcome: { status: 'unknown', evidence: String(error.message).slice(0, 300) } });
    await tasks.journal(root, id, { type: 'state', assignment, state: 'incomplete' });
    throw error;
  }
}
module.exports = { registerTaskControls, effect };
