'use strict';
const { randomUUID } = require('node:crypto');
const { capture, assertCurrent } = require('./vaultBoundary');

function registerWorkflows({ ipcMain, vault, store, request, busy, changed }) {
  const active = new Set(), pending = new Map();
  const occupied = () => active.size > 0 || pending.size > 0;
  async function runReserved(id, prepare, guard) {
    const reservation = { terminal: false }; pending.set(id, reservation);
    try {
      if (prepare) await prepare();
      active.add(id);
      await request('workflow.run', { workflow_id: id });
      guard();
      if (!reservation.terminal) active.add(id);
    } catch (error) { active.delete(id); throw error; }
    finally { pending.delete(id); }
  }
  const guarded = async run => {
    const owner = capture(vault); const result = await run(owner); assertCurrent(vault, owner); return result;
  };
  ipcMain.handle('assistant:workflows', () => guarded(owner => store.list(owner.root, new Set([...active, ...pending.keys()]))));
  ipcMain.handle('assistant:workflow', (_e, id) => guarded(() => request('workflow.inspect', { workflow_id: String(id) })));
  ipcMain.handle('assistant:startWorkflow', (_e, definition) => guarded(async owner => {
    if (busy() || occupied()) throw new Error('Finish or pause the current work first');
    const id = randomUUID();
    await runReserved(id, async () => {
      await request('workflow.create', { workflow_id: id, definition });
      assertCurrent(vault, owner);
    }, () => assertCurrent(vault, owner));
    changed(); return id;
  }));
  ipcMain.handle('assistant:runWorkflow', (_e, id) => guarded(async owner => {
    if (busy() || occupied()) throw new Error('Finish or pause the current work first');
    await runReserved(String(id), null, () => assertCurrent(vault, owner));
    changed(); return true;
  }));
  ipcMain.handle('assistant:checkWorkflow', (_e, id, order) => guarded(() => request('workflow.source_check', { workflow_id: String(id), order_id: String(order) })));
  ipcMain.handle('assistant:controlWorkflow', (_e, id, action, reason, change) => guarded(async () => {
    const result = await request('workflow.control', { workflow_id: String(id), action, reason, change });
    changed(); return result;
  }));
  return {
    busy() { return occupied(); },
    event(event) {
      if (event.type === 'reset' || event.type === 'unavailable') { active.clear(); changed(); return; }
      if (event.type !== 'workflow_progress') return;
      if (event.state !== 'running') {
        active.delete(event.workflow_id);
        const reservation = pending.get(event.workflow_id);
        if (reservation) reservation.terminal = true;
      }
      changed();
    },
    reset() { active.clear(); },
  };
}
module.exports = { registerWorkflows };
