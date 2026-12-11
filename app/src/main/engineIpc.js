'use strict';
/*
 * The assistant's live session with the engine (integra-engine), and the page's IPC for it.
 *
 * The engine is a separate process. It asks this process to read and change the vault
 * ("host calls"), and every answer is checked against the vault and session it was opened for:
 * a vault switch, a reopened vault or an engine restart in the meantime must never let an old
 * session's request through. That check is `stillCurrent`, and it runs after every await.
 *
 * The engine's requests into the app are answered in engineHostCalls.js; settings, keys and
 * one-off engine questions live in engineSettings.js.
 */
const { indexKey } = require('./sealed/indexKey');
const { ipcMain, app, dialog } = require('electron');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { EngineClient } = require('./engineClient');
const { createCredentialStore, DEFAULT_PROVIDER, DEFAULT_JEV, EXPAND } = require('./localCredentials');
const { VaultHost } = require('./vaultHost');
const { sendToWindow } = require('./windowEvents');
const { assistantSettings } = require('./securityPolicy');
const { capture, assertCurrent } = require('./vaultBoundary');
const { SkillTrust } = require('./skillTrust');
const { osCredentialProtection } = require('./credentialProtection');
const { TaskStore } = require('./tasks');
const { createClientRequest } = require('./engineControls');
const { ConversationStore } = require('./conversationState');
const { registerMemory } = require('./memoryIpc');
const { PlanningStore } = require('./planningState');
const { registerTaskControls } = require('./taskControls');
const { WorkflowStore } = require('./workflows');
const { registerWorkflows } = require('./workflowIpc');
const { registerInstructions } = require('./instructionIpc');
const { createEngineSettings, resolveAssistantSettings, prepareAssistantSettings } = require('./engineSettings');
const { createHostCalls, offeredCapabilities } = require('./engineHostCalls');
const { resolveEngineCommand: resolveCommand } = require('./engineCommand');
const resolveEngineCommand = prefs => resolveCommand(prefs, { app, env: process.env, resourcesPath: process.resourcesPath });

/** Turns of conversation carried into a restarted engine. */
const REMEMBERED_MESSAGES = 12;

function registerEngine({ vault, index, getWindow, loadState, saveState, localModels = null, hostCalls = {}, pdfText = null, kernel = null,
  skillTrust = new SkillTrust(path.join(app.getPath('userData'), 'skill-trust.json')),
  credentialStore = createCredentialStore(path.join(app.getPath('userData'), 'credentials.json'), osCredentialProtection()),
  tasks = new TaskStore(path.join(app.getPath('userData'), 'tasks')) }) {
  const conversations = new ConversationStore(tasks);
  const planning = new PlanningStore(app.getPath('userData'));
  const workflowStore = new WorkflowStore(path.join(app.getPath('userData'), 'research-workflows'));
  let workflows = null;
  // `pdfText` is the page's PDF reader, asked for a document's pages (pdfExtract.js in main): the
  // host serves a PDF's text the way it serves a note's, so the engine reads either without knowing.
  const host = new VaultHost(vault, index, { extractPdf: pdfText });
  const memory = registerMemory({ ipcMain, tasks, vault, read: name => host.read(name) });
  const approvals = new Map();   // call id → a pending action approval
  const engineEnv = async settings => ({ ...await credentialStore.environment(settings),
    INTEGRA_PRIVATE_PATHS: JSON.stringify([app.getPath('userData')]) });

  // --- The session --------------------------------------------------------------------------
  let client = null, session = null, opening = null, root = null, sessionOwner = null;
  let generation = 0, fullAccessApproved = false, busy = false;
  let sessionMeta = { capabilities: [], settings: {} };
  // The conversation the panel shows, kept here too: an engine that restarts under it (a crash, a
  // new key, new settings) is opened with it, so the assistant does not forget what the page still shows.
  let said = [];
  let asking = null;             // the turn in progress: { message, answer }
  let chatId = randomUUID();
  // Durable tasks (tasks.js): the turn running now ({id, turn, root}), and a task the next turn of this
  // chat continues because its engine went away under it.
  let current = null;
  let resumable = null;
  // Events go to the main window, and to anything in this process listening — the launcher's
  // build runs a turn before any main window exists.
  const listeners = new Set();

  const interrupted = () => {
    if (!current) return;
    const { id, root: at } = current;
    current = null;
    resumable = id;
    tasks.interrupt(at, id).catch(() => {});
  };

  /** Keeps `said` (the conversation so far) up to date from the turn's events. */
  function followConversation(event) {
    if (event.type === 'turn_started' || event.type === 'scheduled') asking = { message: String(event.message || ''), answer: '' };
    if (event.type === 'answer' && asking) asking.answer = String(event.text || '');
    if ((event.type === 'done' || event.type === 'unavailable') && asking) {
      if (asking.message && asking.answer) {
        const exchange = [{ role: 'user', content: asking.message }, { role: 'assistant', content: asking.answer }];
        said = [...said, ...exchange].slice(-REMEMBERED_MESSAGES);
      }
      asking = null;
    }
    if (event.type === 'reset') {
      asking = null;
      if (!event.reconnect) { said = []; chatId = randomUUID(); }
    }
  }

  /** An event to the panel and to every listener, stamped with the session it belongs to. */
  const emit = event => {
    workflows?.event(event);
    followConversation(event);
    if (event.type === 'turn_started' || event.type === 'scheduled') busy = true;
    if (event.type === 'done' || event.type === 'unavailable' || event.type === 'reset') busy = false;
    if (event.type === 'unavailable') interrupted();
    if (event.type === 'done' && current && event.task_id === current.id) current = null;
    const stamped = { ...event,
      permissions: fullAccessApproved ? 'full-access' : 'sandbox',
      chat: chatId,
      vault_root: root || vault.root,
      vault_generation: vault.generation,
      engine_generation: generation };
    for (const listen of listeners) listen(stamped);
    sendToWindow(getWindow(), 'assistant:event', stamped);
  };

  async function reset({ reconnect = false, fresh = false } = {}) {
    workflows?.reset();
    // An engine restart keeps what lives here, in the main process: unsaved buffers (stale-write
    // refusal compares against them) and undo records (checked against the file, not the engine).
    // So does a new conversation (`fresh`): only what was said is forgotten.
    const keep = reconnect || fresh;
    if (reconnect) interrupted();
    else { current = null; resumable = null; }
    const buffers = keep ? new Map(host.buffers) : null;
    const undo = keep ? new Map(host.undo) : null;
    fullAccessApproved = false;
    generation++;
    host.invalidate();
    host.skillReview = false;
    const old = client;
    client = null; session = null; root = null; opening = null; sessionOwner = null;
    sessionMeta = { capabilities: [], settings: {} };
    old?.close({ silent: true });
    host.buffers.clear();
    host.undo.clear();
    emit({ type: 'reset', reconnect });
    if (buffers) for (const [name, buffer] of buffers) host.buffers.set(name, buffer);
    if (undo) for (const [name, record] of undo) host.undo.set(name, record);
    for (const entry of approvals.values()) { clearTimeout(entry.timer); entry.resolve({ approved: false }); entry.abort?.abort(); }
    approvals.clear();
  }

  const resolveSettings = saved => resolveAssistantSettings(saved, localModels);
  const clientRequest = createClientRequest({ vault, connect,
    state: () => ({ generation, client, session }),
    beginTask: (id, at) => { current = { id, turn: null, root: at }; },
    failTask: id => { if (current?.id === id) current = null; },
  });
  const instructions = registerInstructions({ ipcMain, tasks, vault, clientRequest });
  const hostCallsFor = createHostCalls({
    live: { get generation() { return generation; }, get session() { return session; }, get root() { return root; },
      get chatId() { return chatId; }, get currentTask() { return current; } },
    vault, host, tasks, conversations, planning, workflowStore, instructions, memory, hostCalls, skillTrust, approvals, emit, dialog, getWindow, setTimeout, kernel,
  });
  const { stillCurrent } = hostCallsFor;

  /** Starts an engine for `owner`'s vault and opens a session in it; resolves to the session id. */
  async function openSession(owner, openedGeneration) {
    const changed = stillCurrent(owner, openedGeneration, 'Assistant session changed');
    const state = await loadState();
    changed();
    root = owner.root;
    sessionOwner = owner;
    const settings = resolveSettings(assistantSettings(state.prefs?.assistant || {}, { stored: true }));
    prepareAssistantSettings(settings);
    const command = resolveEngineCommand(state.prefs);
    if (process.argv.includes('--assistant-demo')) command.push('--demo');
    const env = await engineEnv(settings);
    changed();

    const isLive = event => openedGeneration === generation && vault.root === owner.root
      && vault.generation === owner.generation && (!event.session_id || event.session_id === session);
    const connection = new EngineClient(command, {
      env,
      onEvent: event => { if (isLive(event)) emit(event); },
      onHost: hostCallsFor.handlerFor(owner, openedGeneration),
    });
    client = connection;
    /** Like `changed`, but also closes the engine just started, which nothing else would. */
    const changedSinceStart = () => {
      if (openedGeneration !== generation) { connection.close({ silent: true }); throw new Error('Assistant session changed'); }
      assertCurrent(vault, owner);
    };

    const hello = await connection.hello();
    changedSinceStart();
    sessionMeta = { capabilities: hello.capabilities || [], settings };
    instructions.supported = hello.capabilities.includes('persistent_instructions');
    host.skillReview = hello.capabilities.includes('skill_revision_trust');
    emit({ type: 'status', ...hello, capabilities: hello.capabilities.filter(c => c !== 'skill_approval') });

    const opened = await connection.request('session.open', { vault: root, settings, history: said, general: true, index_key: indexKey(vault),
      capabilities: offeredCapabilities(hello, instructions.supported, hostCalls) });
    changedSinceStart();
    session = opened.session_id;
    return session;
  }

  /** The open session's id, opening one (or reopening a stale one) first. */
  async function connect() {
    if (!vault.isOpen) throw new Error('Open a vault first');
    if (client?.failed) await reset({ reconnect: true });
    if (root && (root !== vault.root || sessionOwner?.generation !== vault.generation)) await reset();
    if (session) return session;
    if (opening) return opening;
    const openedGeneration = generation;
    opening = openSession(capture(vault), openedGeneration);
    // A failed open tears the half-built session down, but the panel keeps what the person is looking at:
    // the conversation they were in front of did not change, and the turn reports the failure itself.
    try {
      return await opening;
    } catch (error) {
      if (openedGeneration === generation) await reset({ reconnect: true });
      throw error;
    } finally {
      if (openedGeneration === generation) opening = null;
    }
  }

  ipcMain.handle('assistant:turn', async (_e, message, active) => {
    if (workflows?.busy()) throw new Error('Pause the research workflow before starting an interactive task');
    const owner = capture(vault);
    const started = generation;
    try {
      const id = await connect();
      assertCurrent(vault, owner);
      if (!client || session !== id) throw new Error('Assistant session changed');
      if (instructions.supported) await instructions.remember(owner.root, message, stillCurrent(owner, started, 'Assistant session changed'));
      const task = { id: resumable || randomUUID() };
      current = { id: task.id, turn: null, root: owner.root };
      emit({ type: 'turn_started', task_id: task.id, message, note: active?.path || null });
      resumable = null;
      const useKernel = kernel?.proposals?.shouldUseKernelTurn({ kernel, capabilities: sessionMeta.capabilities, settings: sessionMeta.settings, active });
      if (useKernel && kernel.scopeConfig.scopes.vault) {
        await kernel.vaultSync.syncVault(vault);
        stillCurrent(owner, started, 'Assistant session changed')();
      }
      const reply = useKernel
        ? await client.request('kernel.turn', kernel.proposals.buildKernelTurnPayload({ kernel, sessionId: id, message, active, task, said }))
        : await client.request('turn', { session_id: id, message, active_note: active, task });
      if (current?.id === task.id) current.turn = reply?.turn_id ?? null;
      return reply;
    } catch (error) {
      // A reset since (a new conversation, new settings) already ended this turn in the panel.
      if (vault.root === owner.root && vault.generation === owner.generation && generation === started) emit({ type: 'done', status: 'error' });
      throw error;
    }
  });
  ipcMain.handle('assistant:pause', async () => {
    if (!busy || !current || !client || !session) throw new Error('No task is running');
    const owner = capture(vault), target = current.id;
    await client.request('pause', { session_id: session, task_id: target });
    assertCurrent(vault, owner); resumable = target; return true;
  });
  ipcMain.handle('assistant:steer', async (_e, message) => {
    const owner = capture(vault), target = current;
    if (!busy || !target || target.root !== owner.root || !client || !session) throw new Error('No task is running');
    if (typeof message !== 'string' || !message.trim() || message.length > 4000) throw new Error('Give steering text of 1–4000 characters');
    const result = await client.request('task.steer', { session_id: session, task_id: target.id, message: message.trim() });
    assertCurrent(vault, owner); return result;
  });
  // Starting the engine is the slow part of a first question (seconds, the first time macOS sees a
  // new build): begin while the person is still typing it.
  ipcMain.handle('assistant:warm', () => {
    if (vault.isOpen) connect().catch(() => { /* the turn reports it */ });
    return true;
  });
  // Stopping fences the task first: whatever the engine still sends, no new change of it is written.
  const cancel = async () => {
    if (current) await tasks.cancel(current.root, current.id, current.turn).catch(() => {});
    return session ? client.request('cancel', { session_id: session }) : {};
  };
  ipcMain.handle('assistant:cancel', cancel);
  ipcMain.handle('assistant:tasks', () => vault.isOpen ? tasks.list(vault.root) : []);
  ipcMain.handle('assistant:task', (_e, id) => clientRequest('task.inspect', { task_id: String(id) }));
  registerTaskControls({ ipcMain, tasks, vault, clientRequest, reset,
    busy: () => busy, select: id => { resumable = id; }, emit });
  workflows = registerWorkflows({ ipcMain, vault, store: workflowStore, request: clientRequest,
    identity: tasks.identity,
    readNote: name => host.read(name),
    busy: () => busy, changed: () => sendToWindow(getWindow(), 'assistant:workflowsChanged', {}) });
  ipcMain.handle('assistant:proposal', (_e, id, accept) => (
    kernel?.capGate?.proposals?.has(id)
      ? kernel.proposals.resolveKernelProposal({ kernel, host, proposalId: id, accept, emit })
      : clientRequest(accept ? 'proposal.accept' : 'proposal.reject', { proposal_id: id })
  ));

  ipcMain.handle('assistant:mode', async (_e, general, permissions) => {
    if (typeof general !== 'boolean' || !['sandbox', 'full-access'].includes(permissions)) throw new Error('Invalid assistant permissions');
    const owner = capture(vault);
    const id = await connect();
    const connection = client;
    const started = generation;
    // Everything below waits on the person or the engine; the session must be the same one after each wait.
    const sameSession = () => {
      assertCurrent(vault, owner);
      if (started !== generation || connection !== client || id !== session) throw new Error('Assistant session changed');
    };
    assertCurrent(vault, owner);
    if (permissions === 'full-access' && !fullAccessApproved) {
      // In a shared vault other people write the notes the assistant reads, and a note can carry
      // instructions meant for it: commands stay in the sandbox, and going beyond it asks each time.
      if (await host.live?.shared?.()) throw new Error('Full access is off in shared vaults: other people write these notes, and a note can carry instructions for the assistant. Commands run in the sandbox, and anything beyond it asks you first.');
      const { response } = await dialog.showMessageBox(getWindow(), { type: 'warning',
        buttons: ['Cancel', 'Enable full access'], defaultId: 0, cancelId: 0,
        message: 'Allow full access for this assistant session?',
        detail: 'Commands can read and change files outside the vault and use the network without individual approval, '
          + 'and file changes apply immediately. Full access lasts until this session ends or you switch back to Review changes.' });
      if (response !== 1) throw new Error('Full access cancelled');
      sameSession();
    }
    // Asked again: the vault may have become shared while the dialog was open.
    if (permissions === 'full-access' && await host.live?.shared?.()) throw new Error('Full access is off in shared vaults');
    sameSession();
    const result = await connection.request('session.mode', { session_id: id, general: true, permissions });
    sameSession();
    fullAccessApproved = permissions === 'full-access';
    return result;
  });

  ipcMain.handle('assistant:approve', async (_e, id, approved) => {
    const entry = approvals.get(id);
    // The page can cancel a request; only the single native confirmation can grant it.
    if (entry && approved === false) entry.settle(false);
    return false;
  });
  ipcMain.handle('assistant:buffer', (_e, record) => host.buffer(record));
  ipcMain.handle('assistant:undo', async (_e, name) => {
    const result = await host.undoEdit(name);
    if (result.ok) emit({ type: 'applied', undo: true, ...result });
    return result;
  });

  const { credentials, settings, providerModels, verifier, apple, explainRelease, roles, procedureContext } = createEngineSettings({
    loadState, saveState, credentialStore, engineEnv, engineCommand: resolveEngineCommand, EngineClient, dialog, getWindow,
    restart: () => reset({ reconnect: Boolean(session || said.length) }),
    resolveSettings,
    assistantSettings,
    defaults: { provider: DEFAULT_PROVIDER, jev: DEFAULT_JEV, expand: EXPAND },
  });
  ipcMain.handle('assistant:credentials', (_e, op, args) => credentials(op, args));
  ipcMain.handle('assistant:settings', (_e, value) => settings(value));
  ipcMain.handle('assistant:providerModels', () => providerModels());
  ipcMain.handle('assistant:verifier', (_e, op) => verifier(op));
  ipcMain.handle('assistant:apple', () => apple());
  ipcMain.handle('assistant:roles', () => roles());
  /** New conversation: the panel and the engine start over in the same vault (assistant.js). */
  ipcMain.handle('assistant:newConversation', async () => { await reset({ fresh: true }); return true; });
  // A citation into a PDF: which page the cited line is on, so the reader can open there. Null for
  // anything that is not a PDF, and for a PDF that cannot be read — the citation still opens.
  ipcMain.handle('assistant:pdfPage', (_e, notePath, line) => host.pageOf(notePath, line));
  ipcMain.handle('assistant:forgetSkills', async () => { await reset(); await skillTrust.forget(); return true; });

  return {
    reset, credentials, settings, providerModels, verifier, apple, explainRelease, localModels, host, planning, procedureContext,
    // Wizard mutations share the same durable journal, including when no vault is open.
    effect: (kind, intent, dispatch) => require('./taskControls').effect(tasks, vault.isOpen ? vault.root : app.getPath('userData'), kind, intent, dispatch),
    /**
     * Carry on a chat from AI activity (activityIpc.js): the panel starts over and shows what was
     * said, and the engine is opened with it, as after a restart. `turns`: [{prompt, answer, start}].
     */
    async resume(id, turns) {
      await reset({ fresh: true });
      said = turns
        .filter(t => t.prompt && t.answer)
        .flatMap(t => [{ role: 'user', content: t.prompt }, { role: 'assistant', content: t.answer }])
        .slice(-REMEMBERED_MESSAGES);
      chatId = id;
      const tasksHere = await tasks.list(vault.root).catch(() => []);
      resumable = tasksHere.find(t => t.chat === id && t.state === 'interrupted')?.id || null;
      emit({ type: 'conversation', messages: turns.map(t => ({ prompt: t.prompt || '', answer: t.answer || '', at: t.start })) });
    },
    cancel,
    /** One request in the open vault's session, opening it if needed. */
    request: clientRequest,
    identity: tasks.identity,
    readNote: name => host.read(name),
    subscribe(listen) { listeners.add(listen); return () => listeners.delete(listen); },
    /** An event of the app's own into the stream — a scheduled task announcing its turn. */
    announce: emit,
    get busy() { return busy || workflows?.busy(); },
    get generation() { return generation; },
  };
}
module.exports = { registerEngine, resolveEngineCommand };
