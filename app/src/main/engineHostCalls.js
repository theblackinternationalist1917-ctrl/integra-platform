'use strict';
/*
 * The engine's requests into the app ("host calls"): read and change the vault, ask the person's
 * permission, read and write durable task, conversation, planning and workflow state.
 *
 * A host call is answered for one session only: the one opened at a given `generation` on a
 * given vault (`owner`). Every await is followed by a check that both are still the live ones,
 * so a vault switch or engine restart part-way through cannot let an old session write.
 * engineIpc.js owns the session and hands in `live`, which reads its current state.
 */

const { permissionRequest, displayAction } = require('./securityPolicy');
const { assertCurrent } = require('./vaultBoundary');

/** How long an action approval waits for the person before it counts as refused. */
const APPROVAL_TIMEOUT_MS = 120000;

/** The host calls this app answers, given what the engine says it can use. */
function offeredCapabilities(hello, instructionsSupported, hostCalls) {
  const has = name => hello.capabilities.includes(name);
  return [
    'ui.openui', 'vault.search', 'vault.read', 'vault.apply', 'vault.list', 'vault.grep', 'vault.properties', 'vault.links', 'vault.workcopy', 'permission.request',
    ...(has('tasks') ? ['task.read', 'task.journal'] : []),
    ...(has('task_children') ? ['task.children'] : []),
    ...(instructionsSupported ? ['instructions.read'] : []),
    ...(has('knowledge_memory') ? ['memory.read'] : []),
    ...(has('conversation_state') ? ['conversation.read', 'conversation.write'] : []),
    ...(has('plan_checkpoints') ? ['planning.read', 'planning.write'] : []),
    ...(has('sequential_workflows') ? ['workflow.read', 'workflow.write'] : []),
    ...Object.keys(hostCalls),
  ];
}

/**
 * @param deps.live        getters for the session: generation, session, root, chatId, currentTask
 * @param deps.vault, deps.host, deps.tasks, deps.conversations, deps.planning, deps.workflowStore,
 *        deps.instructions, deps.hostCalls, deps.skillTrust   the stores and services calls go to
 * @param deps.approvals   call id → pending approval, shared with the page's assistant:approve
 * @param deps.emit        sends an event to the panel
 * @param deps.dialog, deps.getWindow   for the skill-trust dialog
 * @param deps.setTimeout  the caller's timer, so tests that control time control the approval timeout
 */
function createHostCalls(deps) {
  const { live, vault, host, tasks, conversations, planning, workflowStore, instructions, memory, hostCalls, skillTrust, approvals, emit, dialog, getWindow, setTimeout, kernel = null } = deps;

  /** A check to run after every await: throws unless `owner`'s vault and the session generation are still the live ones. */
  const stillCurrent = (owner, openedGeneration, message = 'Session expired') => () => {
    assertCurrent(vault, owner);
    if (openedGeneration !== live.generation) throw new Error(message);
  };

  /** The engine asks to run something outside the sandbox: hold the request until the person answers. */
  async function requestPermission(msg, owner, openedGeneration, check) {
    if (msg.arguments?.kind === 'skill') {
      if (!host.skillReview) return { approved: false };
      const result = await skillTrust.approve(msg.arguments, host, dialog, getWindow());
      check();
      return result;
    }
    const { task_id: taskId, ...request } = msg.arguments || {};
    if (taskId && taskId !== live.currentTask?.id) throw new Error('Approval task changed');
    const args = permissionRequest(request);
    if (approvals.has(msg.call_id)) throw new Error('Invalid approval request');
    // Ring 1 Session Grant fast-path: if the person already allowed this research domain for the
    // session via CapGate, approve immediately without popping another modal.
    let urlHost = null;
    if (args.url && kernel?.capGate) {
      try {
        urlHost = new URL(args.url).hostname.toLowerCase();
        const lease = kernel.activeLease || kernel.refreshDefaultLease();
        if (kernel.capGate.assertCanFetchUrl(lease.leaseId, args.url)) {
          return { approved: true, sessionGranted: true };
        }
      } catch { /* fall through to explicit main-process confirmation */ }
    }
    return new Promise(resolve => {
      const abort = new AbortController();
      const entry = { resolve, args, owner, generation: openedGeneration, abort };
      const settle = approved => {
        if (approvals.get(msg.call_id) !== entry) return;
        clearTimeout(entry.timer); approvals.delete(msg.call_id);
        resolve({ approved }); abort.abort();
        emit({ type: 'approval_resolved', call_id: msg.call_id, approved });
      };
      entry.settle = settle;
      entry.timer = setTimeout(() => settle(false), APPROVAL_TIMEOUT_MS);
      approvals.set(msg.call_id, entry);
      emit({ type: 'approval', native: true, call_id: msg.call_id, ...msg.arguments });
      (async () => {
        try {
          const buttons = urlHost && kernel?.capGate
            ? ['Cancel', 'Allow once', `Allow ${urlHost} for session`]
            : ['Cancel', 'Allow once'];
          const { response } = await dialog.showMessageBox(getWindow(), { type: 'warning', signal: abort.signal,
            buttons, defaultId: 0, cancelId: 0,
            message: 'Allow this assistant action?',
            detail: [args.reason, args.command || args.url, args.cwd].filter(Boolean).map(displayAction).join('\n\n') });
          check();
          if (response === 2 && urlHost && kernel?.capGate) {
            const lease = kernel.activeLease || kernel.refreshDefaultLease();
            kernel.capGate.grantSessionDomain(lease.leaseId, urlHost);
          }
          settle(response === 1 || response === 2);
        } catch { settle(false); }
      })();
    });
  }

  /** Answers the engine's host calls for the session opened at `openedGeneration` on `owner`'s vault. */
  function handlerFor(owner, openedGeneration) {
    const check = stillCurrent(owner, openedGeneration);
    return async msg => {
      if (openedGeneration !== live.generation || msg.session_id !== live.session || live.root !== vault.root) throw new Error('Session expired');
      assertCurrent(vault, owner);
      const name = msg.name;

      if (name === 'permission.request') return requestPermission(msg, owner, openedGeneration, check);
      if (name === 'memory.read') return memory.list(owner.root, check);
      if (name === 'instructions.read') return instructions.list(owner.root, check);
      if (name === 'conversation.read' || name === 'conversation.write') return conversations.handle(owner.root, live.chatId, name, msg.arguments, check);
      if (name === 'planning.read' || name === 'planning.write') return planning.handle(name, msg.arguments, check);
      if (name === 'workflow.read' || name === 'workflow.write') return workflowStore.handle(owner.root, name, msg.arguments, check);
      if (name === 'task.read' || name === 'task.journal') {
        const result = await tasks.handle(owner.root, name, msg.arguments, { chat: live.chatId });
        assertCurrent(vault, owner);
        return result;
      }

      // A call made on behalf of a cancelled task is refused, so a stopped task changes nothing more.
      const taskId = msg.arguments?.task_id;
      if (taskId && !name.startsWith('task.') && await tasks.fenced(owner.root, taskId, msg.arguments.op_id)) {
        return { ok: false, message: 'The task was cancelled' };
      }

      // App services declare capabilities; a delayed save still belongs to this session.
      if (Object.hasOwn(hostCalls, name)) {
        const guard = () => {
          if (taskId && tasks.isFenced(owner.root, taskId, msg.arguments.op_id)) throw new Error('The task was cancelled');
          check();
        };
        const result = await hostCalls[name](msg.arguments || {}, guard);
        guard();
        return result;
      }

      const result = await host.handle(name, msg.arguments);
      check();
      if (name !== 'vault.apply') return result;
      if (result.ok) emit({ type: 'applied', ...result });
      // The engine needs the outcome, not the note twice over (a long note would exceed its message limit).
      const { old_text: _old, new_text: _new, ...outcome } = result;
      return outcome;
    };
  }

  return { handlerFor, stillCurrent };
}

module.exports = { createHostCalls, offeredCapabilities };
