'use strict';
/*
 * The assistant's settings and keys, and questions asked of a one-off engine (the local
 * verifier's model, Apple Intelligence). Split out of engineIpc.js, which keeps the live
 * session; everything here either changes what the next session starts with or asks a fresh
 * engine that never touches the live one.
 *
 * Everything this needs from Electron and the engine comes in through `createEngineSettings`,
 * so tests can hand in stand-ins.
 */

const hostOf = url => { try { return new URL(url).host.toLowerCase(); } catch { return ''; } };
const { providerModels: listProviderModels } = require('./providerModels');

const CREDENTIAL_OPS = new Set(['credentials.status', 'credentials.set', 'credentials.delete']);

/**
 * @param deps.loadState / deps.saveState   the app's state.json
 * @param deps.credentialStore               the private key file (localCredentials.js)
 * @param deps.engineEnv(settings)            the environment an engine starts with
 * @param deps.engineCommand(prefs)           the command that starts an engine
 * @param deps.EngineClient                   engineClient.js's class
 * @param deps.dialog / deps.getWindow        Electron's native dialogs, and the window they belong to
 * @param deps.restart()                      reconnects the live session, if there is one
 * @param deps.assistantSettings              securityPolicy.js's validator
 * @param deps.defaults                       { provider, jev, expand: { name, url } }
 */
function createEngineSettings(deps) {
  const { loadState, saveState, credentialStore, engineEnv, engineCommand, EngineClient, dialog, getWindow, restart, assistantSettings, defaults } = deps;

  /*
   * Keys are stored in a private local file. Only presence comes back to the page; values enter
   * the engine's environment when it starts, after their saved endpoint has been checked.
   */
  async function credentials(op, args = {}) {
    if (!CREDENTIAL_OPS.has(op)) throw new Error('Unknown credential operation');
    const saved = assistantSettings((await loadState()).prefs?.assistant || {}, { stored: true });
    const names = [saved.key_env || 'OPENCODE_GO_API_KEY', 'TYPESAFE_API_KEY', defaults.expand.name,
      ...(Array.isArray(args.names) ? args.names : [])];
    if (op === 'credentials.status') return { credentials: await credentialStore.status(names) };
    if (typeof args.name !== 'string') throw new Error('Enter a credential name');

    if (op === 'credentials.set') await credentialStore.set(args.name, args.value, endpointFor(args.name, saved));
    else await credentialStore.delete(args.name);
    await restart();
    return { credentials: await credentialStore.status([...names, args.name]) };
  }

  /** The endpoint a key is bound to: it is only ever sent there, whatever the page asks. */
  function endpointFor(name, saved) {
    if (name === 'TYPESAFE_API_KEY') return process.env.TYPESAFE_BASE_URL || defaults.jev;
    if (name === defaults.expand.name) return defaults.expand.url;
    if (name === 'CHUTES_MANAGEMENT_KEY') return 'https://api.chutes.ai';
    const isVerifierKey = saved.verifier === 'model' && saved.verifier_key_env
      && saved.verifier_key_env !== saved.key_env && name === saved.verifier_key_env;
    return (isVerifierKey ? saved.verifier_base_url : saved.base_url) || defaults.provider;
  }

  /** Asks a native yes/no question; resolves true only for the second ("Use …") button. */
  async function confirm(parent, { button, message, detail }) {
    const { response } = await dialog.showMessageBox(parent, { type: 'warning',
      buttons: ['Cancel', button], defaultId: 0, cancelId: 0, message, detail });
    return response === 1;
  }

  /**
   * Read, or save, the provider settings. `parent` owns the endpoint confirmation: the
   * launcher saves them before any vault window exists.
   */
  async function settings(value, parent = getWindow()) {
    const state = await loadState();
    const saved = assistantSettings(state.prefs?.assistant || {}, { stored: true });
    const providerProfiles = { ...(value?.providerProfiles || state.prefs?.assistantProfiles) };
    delete providerProfiles.summit;
    if (value) {
      if (value.engineCommand?.length) throw new Error('Engine commands are configured locally, not through the page');
      value = { ...value, settings: assistantSettings(value.settings) };

      // A new endpoint host is confirmed in a native dialog the page can neither draw nor click.
      // A local model sends nothing anywhere, so it has no host to confirm.
      const before = hostOf(saved.base_url || defaults.provider);
      const after = hostOf(value.settings?.base_url || defaults.provider);
      if (after && after !== before && value.settings?.provider !== 'local') {
        const ok = await confirm(parent, { button: 'Use ' + after,
          message: `Send assistant requests to ${after}?`,
          detail: value.settings?.provider==='claude-plan' ? 'Your questions and assistant context will go to Anthropic through your unmodified Claude Code runtime. Integra retains control of tools and edit approvals. No API key is required for subscription access.' : value.settings?.provider==='chatgpt-plan' ? 'Your questions and assistant context will go to OpenAI using your connected ChatGPT plan. Credentials stay on this device. No API key is required.' : `Your prompts and vault excerpts will go to ${after}. Saved keys stay tied to the host they were saved for, so ${before}'s key will not be sent there — save a key for ${after} to use it.` });
        if (!ok) throw new Error('Endpoint change cancelled');
      }

      const oldVerifier = saved.verifier === 'model' ? hostOf(saved.verifier_base_url) : '';
      const newVerifier = value.settings.verifier === 'model' ? hostOf(value.settings.verifier_base_url) : '';
      if (newVerifier && newVerifier !== oldVerifier) {
        const ok = await confirm(parent, { button: 'Use ' + newVerifier,
          message: `Send verification requests to ${newVerifier}?`,
          detail: `Assistant answers and vault excerpts will be sent to ${newVerifier} for verification.` });
        if (!ok) throw new Error('Verifier endpoint change cancelled');
      }

      await engineEnv(value.settings); // also refuses a shared key assigned to different hosts
      state.prefs = { ...state.prefs, assistant: value.settings, assistantProfiles: providerProfiles };
      delete state.prefs.engineCommand;
      await saveState(state);
      // A conversation in progress carries on under the new settings, as it does after a new key.
      await restart(value.settings);
    }
    return {
      settings: assistantSettings(state.prefs?.assistant || {}, { stored: true }),
      engineCommand: [],
      providerProfiles,
    };
  }

  /** One request to a fresh engine, closed afterwards, so it never waits on (or disturbs) a live session. */
  async function askFreshEngine(op, timeout, fields = {}) {
    const state = await loadState();
    const saved = assistantSettings(state.prefs?.assistant || {}, { stored: true });
    const once = new EngineClient(engineCommand(state.prefs), { timeout, env: await engineEnv(saved) });
    try {
      await once.hello();
      return await once.request(op, fields);
    } finally {
      once.close({ silent: true });
    }
  }

  /** The built-in local verifier: whether its model is on this Mac, and the one-time download. */
  async function verifier(op) {
    if (op !== 'verifier.status' && op !== 'verifier.prepare') throw new Error('Unknown verifier operation');
    return askFreshEngine(op, op === 'verifier.prepare' ? 20 * 60000 : 20000);
  }

  /** Whether Apple Intelligence can take jobs on this Mac (the engine's apple.py): {available, reason, message}. */
  const apple = () => askFreshEngine('apple.status', 30000);

  /** Settings → Updates: a plain summary of a release's notes, by a model on this computer, or
      {text: null}. Advisory: it is shown beside the notes and decides nothing (appUpdates.js). */
  const explainRelease = ({ notes, version, modelPath }) =>
    askFreshEngine('updates.explain', 180000, { notes, version, ...(modelPath ? { model_path: modelPath } : {}) });

  async function roles() {
    const saved = assistantSettings((await loadState()).prefs?.assistant || {}, { stored: true });
    const settings = deps.resolveSettings ? deps.resolveSettings(saved) : saved;
    return askFreshEngine('roles.status', 40000, { settings });
  }

  async function procedureContext() {
    const saved = assistantSettings((await loadState()).prefs?.assistant || {}, { stored: true });
    const settings = deps.resolveSettings ? deps.resolveSettings(saved) : saved;
    return { settings, env: await engineEnv(settings) };
  }
  async function providerModels() {
    const state = await loadState();
    return listProviderModels(assistantSettings(state.prefs?.assistant || {}, { stored: true }), credentialStore);
  }

  return { credentials, settings, providerModels, verifier, apple, explainRelease, roles, procedureContext };
}

function resolveAssistantSettings(saved, localModels) {
  if (saved.provider === 'local') return { ...saved, local_model_path: localModels?.pathOf(saved.model) || '' };
  return saved;
}

function prepareAssistantSettings(settings) {
  if (settings.provider === 'local' && !settings.local_model_path) {
    throw new Error('Choose an installed model in Settings → AI → Local models.');
  }
}

module.exports = { createEngineSettings, resolveAssistantSettings, prepareAssistantSettings, hostOf };
