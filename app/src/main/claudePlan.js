'use strict';
// Runs Anthropic's unmodified CLI. It owns sign-in; no Claude account tokens enter Integra.
const path = require('node:path');
const crypto = require('node:crypto');
const { readPrivateJson, writePrivateJson, serialQueue } = require('./collab/privateFile');
const { capture, assertCurrent } = require('./vaultBoundary');
const {
  runClaude, inference, unpack, environment, findBinary, resolveBinary, installClaude,
} = require('./claudeRuntime');

const CLAUDE_MODELS = [
  { id: 'sonnet', name: 'Claude Sonnet', tools: true },
  { id: 'opus', name: 'Claude Opus', tools: true },
  { id: 'haiku', name: 'Claude Haiku', tools: true },
];

function registerClaude({ ipcMain, app, shell, dialog, getWindow, vault, loadState, run = runClaude }) {
  const file = path.join(app.getPath('userData'), 'claude-runtime.json');
  const directory = path.join(app.getPath('userData'), 'claude-work');
  const changes = serialQueue();
  let revision = 0;
  const active = new Set();
  const approvals = new Set();
  app.on?.('before-quit', () => { revision++; for (const abort of active) abort.abort(); });

  const read = () => readPrivateJson(file, 'Claude runtime');
  const save = (record, version = revision) => changes(() => {
    if (version !== revision) throw new Error('Claude connection changed.');
    return writePrivateJson(file, record);
  });
  const binary = async () => (await read()).binary || findBinary();

  const request = async (args, options = {}) => {
    const exe = await binary();
    if (!exe) throw new Error('Install Claude Code or choose its official executable.');
    const abort = new AbortController();
    active.add(abort);
    try { return await run({ binary: exe, args, directory, signal: abort.signal, ...options }); }
    finally { active.delete(abort); }
  };

  const status = async () => {
    if (!await binary()) return { installed: false, connected: false };
    let result;
    try { result = await request(['auth', 'status'], { allowFailure: true }); }
    catch { result = {}; }
    const subscription = result.loggedIn && ['claude.ai', 'oauth_token'].includes(result.authMethod);
    return {
      installed: true,
      connected: Boolean((await read()).enabled && subscription),
      signedIn: Boolean(subscription),
      email: subscription ? result.email || '' : '',
      method: result.authMethod || 'none',
      binding: crypto.createHash('sha256').update(JSON.stringify([result.email, result.orgId, result.subscriptionType])).digest('hex'),
    };
  };

  ipcMain.handle('subscriptions:claude', async (_e, action) => {
    if (action === 'status') return status();
    if (action === 'configure') {
      const chosen = await dialog.showOpenDialog(getWindow(), {
        title: 'Locate Claude Code (claude.exe)',
        properties: ['openFile'],
        ...(process.platform === 'win32' ? { filters: [{ name: 'Claude Code', extensions: ['exe'] }] } : {}),
      });
      if (chosen.canceled) return false;
      revision++;
      await save({ binary: await resolveBinary(chosen.filePaths[0]), enabled: false });
      return status();
    }
    if (action === 'install') {
      revision++;
      if (await binary()) return status();
      const abort = new AbortController();
      active.add(abort);
      try { await installClaude({ signal: abort.signal }); }
      finally { active.delete(abort); }
      if (!await binary()) throw new Error('Claude Code installed, but Integra could not find it. Restart Integra and try again.');
      return status();
    }
    if (action === 'disconnect' || action === 'cancel') {
      revision++;
      for (const c of active) c.abort();
      approvals.clear();
      const r = await read();
      await save({ ...r, enabled: false });
      return { connected: false };
    }
    if (action === 'connect') {
      const version = ++revision;
      const checkVersion = () => { if (version !== revision) throw new Error('Claude connection cancelled.'); };
      const current = await status();
      checkVersion();
      if (!current.signedIn) {
        // Login is performed by Claude Code itself, with its own browser flow and token store.
        const exe = await binary();
        if (!exe) throw new Error('Install Claude Code or choose its official executable.');
        let opened = false;
        const openSignIn = (text) => {
          if (opened) return;
          const url = String(text).match(/https:\/\/(?:claude\.ai|claude\.com|[a-z0-9.-]*anthropic\.com)\/[^\s"'<>]+/i)?.[0];
          if (url && shell) { opened = true; shell.openExternal(url).catch(() => {}); }
        };
        await request(['auth', 'login'], { allowFailure: true, plain: true, timeout: 300000, onOutput: openSignIn });
      }
      checkVersion();
      const after = await status();
      checkVersion();
      if (!after.signedIn) throw new Error('Sign into your Claude subscription in Claude Code first.');
      const r = await read();
      checkVersion();
      await save({ ...r, enabled: true }, version);
      checkVersion();
      return status();
    }
    if (action === 'models') return CLAUDE_MODELS;
    throw new Error('Unknown Claude connection action');
  });

  const complete = async (args, guard, shared = null) => {
    if (shared && (args.tools || []).length) throw new Error('Shared AI cannot run tools.');
    const version = revision;
    const saved = await loadState();
    const settings = saved.prefs?.assistant || {};
    if (settings.provider !== 'claude-plan' || ![settings.model, settings.escalation_model, settings.research_model].includes(args.model)) {
      throw new Error('Select this Claude model in AI settings first.');
    }
    const s = await status();
    guard();
    if (version !== revision) throw new Error('Claude connection changed.');
    if (!s.connected) throw new Error('Connect your Claude subscription in AI settings first.');
    const owner = !shared && vault.isOpen ? capture(vault) : null;
    const key = (shared ? `shared:${shared.id}` : owner ? `${owner.root}:${owner.generation}` : 'launcher') + `:${s.binding}`;
    const verify = () => {
      guard();
      if (version !== revision) throw new Error('Claude connection changed.');
      if (owner) assertCurrent(vault, owner);
    };
    if (!approvals.has(key)) {
      const { response } = await dialog.showMessageBox(getWindow(), {
        type: 'question',
        buttons: ['Cancel', 'Use Claude for this vault'],
        defaultId: 0,
        cancelId: 0,
        message: shared ? `Share this Claude connection with ${shared.name}?` : 'Send AI requests to Claude?',
        detail: shared
          ? 'Vault members can send questions through this device using your plan. Only their supplied question and context are sent. Account credentials and private chats stay here. File, shell and MCP tools are disabled. Provider plan limits and terms still apply. You can stop sharing in vault settings.'
          : 'Claude receives the question, conversation and note context the assistant uses. Its native file, shell and MCP tools are disabled. Integra keeps control of edits and approvals. Credentials remain with Claude Code.',
      });
      verify();
      if (response !== 1) throw new Error('Claude request cancelled.');
      approvals.add(key);
    }
    const plan = inference(args);
    const abort = new AbortController();
    const monitor = setInterval(() => { try { verify(); } catch { abort.abort(); } }, 100);
    active.add(abort);
    try {
      const exe = await binary();
      const result = await run({ binary: exe, ...plan, directory, signal: abort.signal });
      verify();
      return unpack(result, args);
    } finally {
      clearInterval(monitor);
      active.delete(abort);
    }
  };

  return {
    hostCalls: { 'subscription.claudeComplete': complete },
    sharedStatus: async () => {
      const s = await status();
      return {
        connected: s.connected,
        revision: crypto.createHash('sha256').update(JSON.stringify([revision, s.binding, s.connected])).digest('hex'),
      };
    },
    completeShared: (args, guard, shared) => complete(args, guard, shared),
  };
}

module.exports = { registerClaude, runClaude, inference, unpack, environment, findBinary, installClaude };
