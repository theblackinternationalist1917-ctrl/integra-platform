'use strict';
const { capture, assertCurrent } = require('./vaultBoundary');
const CONTROL_OPS = new Set(['turn', 'session.mode', 'proposal.accept', 'proposal.reject', 'task.inspect',
  'conversation.inspect', 'conversation.forget_rule', 'conversation.update_rule']);
// Short operations share the engine's session lock. Preserve their order and original owner.
function createClientRequest({ vault, connect, state, beginTask, failTask }) {
  let controls = Promise.resolve();
  return function clientRequest(op, args = {}, options) {
    const owner = capture(vault), generation = state().generation;
    const ask = async () => {
      assertCurrent(vault, owner);
      if (generation !== state().generation) throw new Error('Assistant session changed');
      const id = await connect();
      assertCurrent(vault, owner);
      const live = state();
      if (!live.client || live.session !== id) throw new Error('Assistant session changed');
      if (op === 'turn' && args.task?.id) beginTask(args.task.id, owner.root);
      try { return await live.client.request(op, { session_id: id, ...args }, options); }
      catch (e) { if (op === 'turn') failTask(args.task?.id); throw e; }
    };
    if (!CONTROL_OPS.has(op)) return ask();
    const result = controls.catch(() => {}).then(ask); controls = result.catch(() => {}); return result;
  };
}
module.exports = { createClientRequest };
