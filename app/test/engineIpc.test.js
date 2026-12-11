'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('an exited engine reconnects with editor conflicts preserved and fresh session permissions', async () => {
  const handlers = new Map(), clients = [], events = [];
  let host;
  class Client {
    constructor() { clients.push(this); }
    async hello() { return { protocol: 2, capabilities: ['host_callbacks'] }; }
    async request(op) {
      if (this.failed) throw new Error('Engine stopped');
      return op === 'session.open' ? { session_id: 'session-' + clients.length } : {};
    }
    close() { this.failed = true; }
  }
  class VaultHost {
    constructor() { host = this; this.buffers = new Map(); this.undo = new Map(); }
    invalidate() { this.buffers.clear(); this.undo.clear(); }
    buffer(record) { this.buffers.set(record.path, record); }
  }
  const electron = { ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, app: { getPath: () => '/fixture/private-data' } };
  const module = { exports: {} };
  const filename = path.join(__dirname, '../src/main/engineIpc.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, process: { env: { INTEGRA_ENGINE: '/fake-engine' }, argv: [] }, setTimeout, clearTimeout,
    require: name => ({ electron, './engineClient': { EngineClient: Client }, './vaultHost': { VaultHost },
      './localCredentials': { createCredentialStore: () => ({}), DEFAULT_PROVIDER: 'https://opencode.ai/zen/go/v1', DEFAULT_JEV: 'https://api.typesafe.ai', EXPAND: { name: 'EXPAND_API_KEY', url: 'https://api.expand.ai' } },
      './windowEvents': { sendToWindow: (_window, _channel, event) => events.push(event) } })[name] || require(name.startsWith('./') ? path.join(__dirname, '../src/main', name) : name),
  }, { filename });
  module.exports.registerEngine({ vault: { isOpen: true, root: '/vault' }, index: {}, getWindow: () => ({}),
    loadState: async () => ({}), saveState: async () => {}, credentialStore: { environment: async () => ({}) } });
  await handlers.get('assistant:turn')(null, 'first', {});
  handlers.get('assistant:buffer')(null, { path: 'note.md', content: 'unsaved text' });
  host.undo.set('note.md', { path: 'note.md', content: 'before the accepted change' });
  clients[0].failed = true;
  await handlers.get('assistant:turn')(null, 'retry', {});
  assert.equal(clients.length, 2);
  assert.equal(host.buffers.get('note.md').content, 'unsaved text');
  // Undo records live in the main process and are checked against the file, not the engine, so an
  // engine restart must not take away the undo of a change the person already accepted.
  assert.equal(host.undo.get('note.md').content, 'before the accepted change');
  assert.ok(events.some(event => event.type === 'reset' && event.reconnect));
});

function loadEngineIpc({ prefs = {}, dialogResponse = 0, vault = { isOpen: false }, onDialog = null, timers = null, kernel = null, localModels = null } = {}) {
  const handlers = new Map(), requests = [], dialogs = [], stored = [], clients = [], state = { prefs };
  class Client {
    constructor(command, options) { this.command = command; this.options = options; clients.push(this); }
    async hello() { return { protocol: 2, capabilities: ['host_callbacks', 'credentials', 'integra_kernel_v2'] }; }
    async request(op, args) { requests.push({ op, args }); return op === 'session.open' ? { session_id: 's' } : { credentials: {} }; }
    close() { this.failed = true; }
  }
  class VaultHost { constructor() { this.buffers = new Map(); this.undo = new Map(); } invalidate() {} }
  const electron = { ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, app: { getPath: () => '/fixture/private-data' },
    dialog: { showMessageBox: async (_window, options) => { dialogs.push(options); return onDialog ? onDialog(options) : { response: dialogResponse }; } } };
  const module = { exports: {} };
  const filename = path.join(__dirname, '../src/main/engineIpc.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, URL, process: { env: { INTEGRA_ENGINE: '/fake-engine' }, argv: [] }, setTimeout: timers?.setTimeout || setTimeout, clearTimeout: timers?.clearTimeout || clearTimeout,
    require: name => ({ electron, './engineClient': { EngineClient: Client }, './vaultHost': { VaultHost },
      './localCredentials': { createCredentialStore: () => ({}), DEFAULT_PROVIDER: 'https://opencode.ai/zen/go/v1', DEFAULT_JEV: 'https://api.typesafe.ai', EXPAND: { name: 'EXPAND_API_KEY', url: 'https://api.expand.ai' } },
      './windowEvents': { sendToWindow: () => {} } })[name] || require(name.startsWith('./') ? path.join(__dirname, '../src/main', name) : name),
  }, { filename });
  const engine = module.exports.registerEngine({ vault, index: {}, getWindow: () => ({}), kernel, localModels,
    loadState: async () => JSON.parse(JSON.stringify(state)), saveState: async next => { state.prefs = next.prefs; },
    credentialStore: {
      environment: async () => ({}), status: async names => Object.fromEntries(names.map(name => [name, false])),
      set: async (name, value, url) => { stored.push({ name, value, url }); }, delete: async () => {},
    } });
  return { handlers, requests, dialogs, stored, state, clients, engine, vault };
}

test('ordinary local chat forwards the open note and scans the graph only after a kernel opt-in', async () => {
  const vault = { isOpen: true, root: '/vault', generation: 1 };
  let scans = 0;
  const { handlers, requests } = loadEngineIpc({
    vault, localModels: { pathOf: () => '/model.gguf' },
    prefs: { assistant: { provider: 'local', model: 'fixture' } },
    kernel: {
      proposals: require('../src/kernel/proposalApply'),
      scopeConfig: { scopes: { vault: true } },
      activeLease: { leaseId: 'lease' },
      identity: { publicKey: 'local' },
      vaultSync: { async syncVault(owner) { assert.equal(owner, vault); scans++; } },
    },
  });
  const note = { path: 'note.md' };
  await handlers.get('assistant:turn')(null, 'Summarize this note', note);
  assert.equal(requests.find(r => r.op === 'turn').args.active_note, note);
  await handlers.get('assistant:cancel')();
  assert.equal(requests.at(-1).op, 'cancel');
  assert.equal(scans, 0);
  await handlers.get('assistant:settings')(null, { settings: { provider: 'local', model: 'fixture', harness: 'kernel' } });
  await handlers.get('assistant:turn')(null, 'Search the experimental index', {});
  assert.equal(requests.at(-1).op, 'kernel.turn');
  assert.equal(scans, 1);
});

test('a saved Summit GGUF opens with the built-in local provider', async () => {
  const model = 'local-nanbeige4.3-3b-q4_k_m';
  const { handlers, requests, dialogs } = loadEngineIpc({
    vault: { isOpen: true, root: '/vault', generation: 1 },
    localModels: { pathOf: id => id === model ? '/model.gguf' : null },
    prefs: {
      assistant: { provider: 'summit', model, base_url: 'http://127.0.0.1:8091/v1', provider_tools: false },
      assistantProfiles: { summit: { model }, opencode: { model: 'fixture' } },
    },
  });
  const { providerProfiles } = await handlers.get('assistant:settings')(null);
  assert.deepEqual(providerProfiles, { opencode: { model: 'fixture' } });
  await handlers.get('assistant:turn')(null, 'Hello', {});
  const { args: { settings } } = requests.find(({ op }) => op === 'session.open');
  assert.equal(settings.provider, 'local');
  assert.equal(settings.model, model);
  assert.equal(settings.local_model_path, '/model.gguf');
  assert.equal(settings.base_url, 'http://127.0.0.1:1/v1');
  assert.equal(settings.provider_tools, undefined);
  assert.equal(dialogs.length, 0);
});

test('a saved Summit adapter asks for a local model and cannot be re-enabled', async () => {
  const { handlers, requests } = loadEngineIpc({
    vault: { isOpen: true, root: '/vault', generation: 1 },
    prefs: { assistant: { provider: 'summit', model: 'red-4b-v8' } },
  });
  const { settings } = await handlers.get('assistant:settings')(null);
  assert.equal(settings.provider, 'local');
  assert.equal(settings.model, '');
  await assert.rejects(handlers.get('assistant:turn')(null, 'Hello', {}), /Choose an installed model/);
  assert.equal(requests.length, 0);
  await assert.rejects(handlers.get('assistant:settings')(null, { settings: { provider: 'summit' } }), /Invalid provider/);
});

test('a key binds to the saved endpoint, never to one the page supplies', async () => {
  const { handlers, stored } = loadEngineIpc({ prefs: { assistant: { base_url: 'https://api.provider.example/v1' } } });
  await handlers.get('assistant:credentials')(null, 'credentials.set',
    { name: 'PROVIDER_API_KEY', value: 'sk-secret-value', base_url: 'https://attacker.example/v1' });
  assert.equal(stored[0].url, 'https://api.provider.example/v1');
});

test('the Expand key binds to api.expand.ai whatever the provider is', async () => {
  const { handlers, stored } = loadEngineIpc({ prefs: { assistant: { base_url: 'https://api.provider.example/v1' } } });
  await handlers.get('assistant:credentials')(null, 'credentials.set',
    { name: 'EXPAND_API_KEY', value: 'xpnd_secret', base_url: 'https://attacker.example/v1' });
  assert.equal(stored[0].url, 'https://api.expand.ai');
});

test('a new endpoint host needs the native confirmation, and Cancel saves nothing', async () => {
  const { handlers, dialogs, state } = loadEngineIpc({ dialogResponse: 0 });
  await assert.rejects(handlers.get('assistant:settings')(null,
    { settings: { base_url: 'https://attacker.example/v1' }, engineCommand: [] }), /cancelled/);
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].message, /attacker\.example/);
  assert.equal(state.prefs.assistant, undefined);
});

test('confirming the new host saves it; a same-host change asks nothing', async () => {
  const confirmed = loadEngineIpc({ dialogResponse: 1 });
  await confirmed.handlers.get('assistant:settings')(null, { settings: { base_url: 'https://api.other.example/v1' }, engineCommand: [] });
  assert.equal(confirmed.state.prefs.assistant.base_url, 'https://api.other.example/v1');
  const same = loadEngineIpc({ prefs: { assistant: { base_url: 'https://opencode.ai/zen/go/v1' } } });
  await same.handlers.get('assistant:settings')(null, { settings: { base_url: 'https://opencode.ai/zen/go/v2', model: 'm' }, engineCommand: [] });
  assert.equal(same.dialogs.length, 0);
});

test('the renderer cannot select native programs or host filesystem settings', async () => {
  const h = loadEngineIpc();
  for (const input of [
    { settings: {}, engineCommand: ['/arbitrary/program'] },
    { settings: { trace_path: '/outside/log' } },
    { settings: { local_model_path: '/outside/model.gguf' } },
    { settings: { capture_content: true } },
    { settings: { future_authority: '/outside' } },
  ]) await assert.rejects(h.handlers.get('assistant:settings')(null, input));
  assert.equal(h.requests.length, 0); assert.equal(h.state.prefs.assistant, undefined);
});

test('changing the model verifier endpoint needs its own native confirmation', async () => {
  const h = loadEngineIpc();
  await assert.rejects(h.handlers.get('assistant:settings')(null, { settings: {
    base_url: 'https://opencode.ai/zen/go/v1', verifier: 'model', verifier_base_url: 'https://other.example/v1', verifier_model: 'm',
  } }), /cancelled/);
  assert.equal(h.dialogs.length, 1); assert.match(h.dialogs[0].message, /verification.*other\.example/);
});

test('full access requires native approval in the same live session', async () => {
  const vault = { isOpen: true, root: '/vault', generation: 1 };
  const h = loadEngineIpc({ vault });
  await assert.rejects(h.handlers.get('assistant:mode')(null, true, 'full-access'), /cancelled/);
  assert.equal(h.requests.some(r => r.op === 'session.mode'), false);
  h.engine.reset();
  const stale = loadEngineIpc({ vault, onDialog: async () => { await stale.engine.reset(); return { response: 1 }; } });
  await assert.rejects(stale.handlers.get('assistant:mode')(null, true, 'full-access'), /session changed/);
  assert.equal(stale.requests.some(r => r.op === 'session.mode'), false);
  const accepted = loadEngineIpc({ vault, dialogResponse: 1 });
  await accepted.handlers.get('assistant:mode')(null, true, 'full-access');
  assert.equal(accepted.requests.find(r => r.op === 'session.mode').args.permissions, 'full-access');
});

test('an action approval cannot outlive reset and skill requests always fail closed', async () => {
  const vault = { isOpen: true, root: '/vault', generation: 1 };
  const h = loadEngineIpc({ vault, onDialog: async () => { await h.engine.reset(); return { response: 1 }; } });
  await h.engine.request('turn', { message: 'fixture' });
  const onHost = h.clients[0].options.onHost;
  const skill = await onHost({ session_id: 's', name: 'permission.request', call_id: 'skill', arguments: { kind: 'skill' } });
  assert.equal(skill.approved, false);
  const result = onHost({ session_id: 's', name: 'permission.request', call_id: 'p', arguments: { command: 'fixture', reason: 'fixture' } });
  const decision = await h.handlers.get('assistant:approve')(null, 'p', true);
  assert.equal(decision, false); assert.equal((await result).approved, false);
  assert.equal(await h.handlers.get('assistant:approve')(null, 'p', true), false);
  assert.equal(h.dialogs.length, 1, 'one native prompt, no preliminary chat approval');
});

test('a broader action uses one native confirmation and renderer IPC cannot grant it', async () => {
  let finish;
  const h = loadEngineIpc({ vault: { isOpen: true, root: '/vault', generation: 1 },
    onDialog: () => new Promise(resolve => { finish = resolve; }) });
  await h.engine.request('turn', {});
  assert.equal(h.requests.find(r => r.op === 'session.open').args.general, true);
  const permission = h.clients[0].options.onHost({ session_id: 's', name: 'permission.request', call_id: 'one',
    arguments: { command: 'fixture', reason: 'Outside sandbox' } });
  assert.equal(h.dialogs.length, 1);
  assert.equal(await h.handlers.get('assistant:approve')(null, 'one', true), false);
  assert.equal(h.dialogs[0].signal.aborted, false);
  finish({ response: 1 });
  assert.equal((await permission).approved, true);
  assert.equal(h.dialogs.length, 1);
});

test('GUI environment passes its actual private directory to the engine', async () => {
  const h = loadEngineIpc({ vault: { isOpen: true, root: '/vault' } });
  await h.engine.request('turn', {});
  assert.deepEqual(JSON.parse(h.clients[0].options.env.INTEGRA_PRIVATE_PATHS), ['/fixture/private-data']);
});

test('approval expiry while the native dialog is open cannot authorize the action', async () => {
  let expire, finishDialog;
  const h = loadEngineIpc({ vault: { isOpen: true, root: '/vault', generation: 1 },
    timers: { setTimeout: fn => { expire = fn; return 1; }, clearTimeout: () => {} },
    onDialog: () => new Promise(resolve => { finishDialog = resolve; }),
  });
  await h.engine.request('turn', {});
  const permission = h.clients[0].options.onHost({ session_id: 's', name: 'permission.request', call_id: 'expired', arguments: { command: 'fixture', reason: 'fixture' } });
  const approve = h.handlers.get('assistant:approve')(null, 'expired', true);
  expire(); finishDialog({ response: 1 });
  assert.equal(await approve, false); assert.equal((await permission).approved, false);
  assert.equal(h.dialogs[0].signal.aborted, true);
});

test('a reopened vault with the same path gets a fresh engine session', async () => {
  const vault = { isOpen: true, root: '/vault', generation: 1 }, h = loadEngineIpc({ vault });
  await h.engine.request('turn', {}); vault.generation++;
  await h.engine.request('turn', {});
  assert.equal(h.clients.length, 2); assert.equal(h.clients[0].failed, true);
});

test('a shared vault never gets full access: other people write the notes the assistant reads', async () => {
  const vault = { isOpen: true, root: '/vault', generation: 1 };
  const h = loadEngineIpc({ vault, dialogResponse: 1 });
  h.engine.host.live = { shared: async () => true };
  await assert.rejects(h.handlers.get('assistant:mode')(null, true, 'full-access'), /Full access is off in shared vaults/);
  assert.equal(h.dialogs.length, 0, 'refused before asking');
  assert.equal(h.requests.some(r => r.op === 'session.mode'), false);
  await h.handlers.get('assistant:mode')(null, true, 'sandbox');
  assert.equal(h.requests.find(r => r.op === 'session.mode').args.permissions, 'sandbox');
});

test('a vault becoming shared while the full-access dialog is open is refused', async () => {
  const vault = { isOpen: true, root: '/vault', generation: 1 };
  let shared = false;
  const h = loadEngineIpc({ vault, dialogResponse: 1, onDialog: () => { shared = true; return { response: 1 }; } });
  h.engine.host.live = { shared: async () => shared };
  await assert.rejects(h.handlers.get('assistant:mode')(null, true, 'full-access'), /Full access is off/);
  assert.equal(h.requests.some(r => r.op === 'session.mode'), false);
});

test('an engine restarted under a conversation is opened with it, and a new vault starts afresh', async () => {
  const vault = { isOpen: true, root: '/vault', generation: 1 };
  const { handlers, requests, clients } = loadEngineIpc({ vault });
  await handlers.get('assistant:turn')(null, 'Summarise the meeting', {});
  clients[0].options.onEvent({ type: 'answer', text: 'Three decisions were made.', session_id: 's' });
  clients[0].options.onEvent({ type: 'done', status: 'completed', session_id: 's' });
  clients[0].failed = true; // the engine exited; the panel still shows the exchange
  await handlers.get('assistant:turn')(null, 'Shorten that', {});
  const plain = (v) => JSON.parse(JSON.stringify(v)); // the engine module runs in its own realm
  const opens = requests.filter(r => r.op === 'session.open');
  assert.deepEqual(plain(opens[0].args.history), []);
  assert.deepEqual(plain(opens[1].args.history), [
    { role: 'user', content: 'Summarise the meeting' }, { role: 'assistant', content: 'Three decisions were made.' }]);
  // Another vault: its own conversation.
  vault.root = '/other'; vault.generation = 2;
  await handlers.get('assistant:turn')(null, 'Hello', {});
  assert.deepEqual(plain(requests.filter(r => r.op === 'session.open').at(-1).args.history), []);
});

test('a new conversation opens the next session with nothing carried over', async () => {
  const vault = { isOpen: true, root: '/vault', generation: 1 };
  const { handlers, requests, clients } = loadEngineIpc({ vault });
  await handlers.get('assistant:turn')(null, 'Summarise the meeting', {});
  clients[0].options.onEvent({ type: 'answer', text: 'Three decisions were made.', session_id: 's' });
  clients[0].options.onEvent({ type: 'done', status: 'completed', session_id: 's' });
  await handlers.get('assistant:newConversation')(null);
  await handlers.get('assistant:turn')(null, 'Hello', {});
  const opens = requests.filter(r => r.op === 'session.open');
  assert.equal(opens.length, 2);
  assert.equal(JSON.stringify(opens[1].args.history), '[]');
});

test('unlimited turn settings pass through the GUI validation', async () => {
  const h = loadEngineIpc();
  await h.handlers.get('assistant:settings')(null, { settings: {
    max_turns: 0, max_turn_tokens: 0, max_input_chars: 0, turn_timeout: 0,
  } });
  assert.equal(h.state.prefs.assistant.max_turns, 0);
  await assert.rejects(h.handlers.get('assistant:settings')(null, { settings: { timeout: 0 } }));
});

test('switching assistant purpose keeps full-access consent until it is revoked', async () => {
  const h = loadEngineIpc({ vault: { isOpen: true, root: '/vault', generation: 1 }, dialogResponse: 1 });
  await h.handlers.get('assistant:mode')(null, false, 'full-access');
  await h.handlers.get('assistant:mode')(null, true, 'full-access');
  assert.equal(h.dialogs.length, 1);
  await h.handlers.get('assistant:mode')(null, false, 'sandbox');
  await h.handlers.get('assistant:mode')(null, false, 'full-access');
  assert.equal(h.dialogs.length, 2);
});

test('role status uses saved settings in a disposable engine without opening a vault session', async () => {
  const h = loadEngineIpc({prefs:{assistant:{model:'configured-model', verifier:'rules', apple_goals:true}}});
  await h.handlers.get('assistant:roles')();
  const request = h.requests.find(r => r.op === 'roles.status');
  assert.equal(request.args.settings.model, 'configured-model');
  assert.equal(request.args.settings.verifier, 'rules');
  assert.equal(request.args.settings.apple_goals, true);
  assert.equal(h.requests.some(r=>r.op==='session.open'),false);
  assert.equal(h.clients[0].failed,true,'the disposable engine was closed');
});

test('background instruction reads finish before proposal decisions and queued decisions cannot cross vaults', async () => {
  const h = loadEngineIpc({vault:{isOpen:true,root:'/vault',generation:1}});
  await h.engine.request('ping');
  const client=h.clients[0], original=client.request.bind(client), dispatched=[];
  let release;
  client.request=async (op,args) => {
    dispatched.push(op);
    if(op==='conversation.inspect') return new Promise(resolve=>{release=resolve;});
    return original(op,args);
  };
  const reading=h.handlers.get('assistant:conversationState')();
  await new Promise(resolve=>setImmediate(resolve));
  const accepting=h.handlers.get('assistant:proposal')(null,'p1',true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(dispatched.includes('proposal.accept'),false,'acceptance did not race the read');
  release({rules:[]}); await reading; await accepting;
  assert.deepEqual(dispatched,['conversation.inspect','proposal.accept']);
  const nextRead=h.handlers.get('assistant:conversationState')();
  await new Promise(resolve=>setImmediate(resolve));
  const queued=h.handlers.get('assistant:proposal')(null,'p2',true);
  const refused=assert.rejects(queued,/Vault changed/);
  h.vault.root='/other'; h.vault.generation++;
  release({rules:[]}); await nextRead; await refused;
  assert.equal(dispatched.filter(op=>op==='proposal.accept').length,1,'no queued decision reached another vault');
});
