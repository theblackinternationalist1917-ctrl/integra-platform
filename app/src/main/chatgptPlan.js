'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const { createChatGPTAuth, RESOURCE } = require('./chatgptAuth');
const { osCredentialProtection } = require('./credentialProtection');
const { capture, assertCurrent } = require('./vaultBoundary');

function responseInput(messages) {
  if (!Array.isArray(messages) || messages.length > 1000) throw new Error('The conversation is too large.');
  const input = [];
  for (const m of messages) {
    if (m.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: m.tool_call_id, output: String(m.content || '') });
      continue;
    }
    if (!['system', 'developer', 'user', 'assistant'].includes(m.role)) {
      throw new Error('Unsupported conversation message');
    }
    const role = m.role === 'system' ? 'developer' : m.role;
    if (typeof m.content === 'string' && m.content) {
      input.push({ role, content: m.content });
    } else if (Array.isArray(m.content)) {
      const content = m.content.map((c) => {
        if (c.type === 'text') return { type: 'input_text', text: c.text };
        if (c.type === 'image_url' && /^data:image\/(png|jpeg|webp);base64,/.test(c.image_url?.url)) {
          return { type: 'input_image', image_url: c.image_url.url };
        }
        throw new Error('Unsupported attachment for ChatGPT plan access.');
      });
      input.push({ role, content });
    }
    for (const call of m.tool_calls || []) {
      input.push({
        type: 'function_call',
        call_id: call.id,
        name: call.function.name,
        arguments: typeof call.function.arguments === 'string'
          ? call.function.arguments
          : JSON.stringify(call.function.arguments),
      });
    }
  }
  return input;
}

async function completePlan({ auth, args, guard = () => {}, fetcher = fetch, signal }) {
  if (typeof args.model !== 'string' || args.model.length > 200) throw new Error('Choose a ChatGPT model.');
  const input = responseInput(args.messages);
  const tools = (args.tools || []).map((t) => ({
    type: 'function',
    name: t.function.name,
    description: t.function.description,
    parameters: t.function.parameters,
    strict: false,
  }));
  const payload = {
    model: args.model,
    input,
    tools,
    store: false,
    stream: true,
    max_output_tokens: args.max_tokens || 4096,
  };
  const encoded = JSON.stringify(payload);
  if (encoded.length > 2 * 1024 * 1024) throw new Error('The AI request is too large.');

  guard();
  const { token } = await auth.access();
  guard();
  const abort = new AbortController();
  const monitor = setInterval(() => { try { guard(); } catch { abort.abort(); } }, 100);
  const combined = AbortSignal.any([abort.signal, AbortSignal.timeout(180000), ...(signal ? [signal] : [])]);
  try {
    const response = await fetcher(`${RESOURCE}/responses`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: encoded,
      redirect: 'error',
      signal: combined,
    });
    if (!response.ok) {
      throw new Error(
        response.status === 401
          ? 'Reconnect your ChatGPT account.'
          : 'ChatGPT plan request failed. Check your plan access or limits.',
      );
    }
    let buffer = '';
    let terminal = null;
    let total = 0;
    const decoder = new TextDecoder();
    for await (const chunk of response.body) {
      guard();
      total += chunk.length;
      if (total > 8 * 1024 * 1024) throw new Error('ChatGPT response is too large.');
      buffer = (buffer + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, '\n');
      for (let at; (at = buffer.indexOf('\n\n')) >= 0;) {
        const frame = buffer.slice(0, at).replace(/\r/g, '');
        buffer = buffer.slice(at + 2);
        const data = frame.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
        if (!data || data === '[DONE]') continue;
        const event = JSON.parse(data);
        if (['response.failed', 'response.incomplete', 'error'].includes(event.type)) {
          throw new Error('ChatGPT could not complete this request. Check plan access and try again.');
        }
        if (event.type === 'response.completed') terminal = event.response;
      }
    }
    guard();
    if (!terminal || terminal.status !== 'completed') {
      throw new Error('ChatGPT connection interrupted before completion.');
    }
    const output = terminal.output || [];
    const allowed = new Set(tools.map((t) => t.name));
    const calls = output.filter((i) => i.type === 'function_call').map((i) => {
      let parsed;
      try { parsed = JSON.parse(i.arguments); }
      catch { throw new Error('ChatGPT returned an incomplete tool request.'); }
      if (!allowed.has(i.name) || typeof i.call_id !== 'string' || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('ChatGPT returned an invalid tool request.');
      }
      return { id: i.call_id, name: i.name, arguments: parsed };
    });
    if (calls.length > 16) throw new Error('Too many tool requests.');
    const text = output
      .filter((i) => i.type === 'message')
      .flatMap((i) => i.content || [])
      .filter((c) => c.type === 'output_text')
      .map((c) => c.text)
      .join('');
    return {
      text,
      tool_calls: calls,
      model: terminal.model || args.model,
      input_tokens: terminal.usage?.input_tokens || 0,
      output_tokens: terminal.usage?.output_tokens || 0,
      tokens_complete: Boolean(terminal.usage),
      finish_reason: calls.length ? 'tool_calls' : 'stop',
    };
  } finally {
    clearInterval(monitor);
  }
}

function registerChatGPT({
  ipcMain, app, shell, dialog, getWindow, vault, loadState,
  fetcher = fetch, protection = osCredentialProtection(),
}) {
  const auth = createChatGPTAuth({
    file: path.join(app.getPath('userData'), 'chatgpt-plan.json'),
    protection,
    appName: require('../../package.json').productName || 'Integra',
    openExternal: (url) => shell.openExternal(url),
    fetcher,
  });
  const approvals = new Set();
  const active = new Set();
  let revision = 0;
  const change = () => {
    revision++;
    for (const abort of active) abort.abort();
    approvals.clear();
  };
  app.on?.('before-quit', () => { change(); auth.cancel(); });

  const models = async () => {
    const { token } = await auth.access();
    const response = await fetcher(`${RESOURCE}/models`, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error('Could not load ChatGPT models.');
    const data = await response.json();
    return (data.models || [])
      .filter((m) => m.visibility === 'list')
      .map((m) => ({ id: m.slug, name: m.display_name || m.slug, tools: true }));
  };

  ipcMain.handle('subscriptions:action', async (_e, action) => {
    if (action === 'status') return auth.status();
    if (action === 'connect') { change(); return auth.signIn(); }
    if (action === 'cancel') { change(); auth.cancel(); return; }
    if (action === 'disconnect') { change(); await auth.disconnect(); return auth.status(); }
    if (action === 'models') return models();
    if (action === 'manage') return shell.openExternal('https://chatgpt.com/#settings');
    if (action === 'claudeInfo') {
      return shell.openExternal('https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan');
    }
    throw new Error('Unknown account action');
  });

  const complete = async (args, guard, shared = null) => {
    if (shared && (args.tools || []).length) throw new Error('Shared AI cannot run tools.');
    const version = revision;
    const check = () => { guard(); if (version !== revision) throw new Error('ChatGPT connection changed.'); };
    const saved = await loadState();
    const assistant = saved.prefs?.assistant;
    if (![assistant?.model, assistant?.escalation_model, assistant?.research_model].includes(args.model)) {
      throw new Error('Choose this ChatGPT model in AI settings first.');
    }
    if (assistant?.provider !== 'chatgpt-plan') throw new Error('Select ChatGPT plan in AI settings first.');
    const owner = !shared && vault.isOpen ? capture(vault) : null;
    const account = await auth.status();
    const key = (shared ? `shared:${shared.id}` : owner ? `${owner.root}:${owner.generation}` : 'launcher') + `:${account.email}`;
    check();
    if (owner) assertCurrent(vault, owner);
    if (!approvals.has(key)) {
      const { response } = await dialog.showMessageBox(getWindow(), {
        type: 'question',
        buttons: ['Cancel', 'Use ChatGPT for this vault'],
        defaultId: 0,
        cancelId: 0,
        message: shared ? `Share this ChatGPT connection with ${shared.name}?` : 'Send AI requests to ChatGPT?',
        detail: shared
          ? 'Vault members can send questions through this device using your plan. Only their supplied question and context are sent. Account credentials and private chats stay here. Provider plan limits and terms still apply. You can stop sharing in vault settings.'
          : 'ChatGPT receives your question, conversation, and note context the assistant uses. Your vault is not synchronized to ChatGPT. Credentials stay on this device. For fully local inference, use a local model and local verification.',
      });
      check();
      if (owner) assertCurrent(vault, owner);
      if (response !== 1) throw new Error('ChatGPT request cancelled.');
      approvals.add(key);
    }
    const abort = new AbortController();
    active.add(abort);
    try {
      return await completePlan({
        auth,
        args,
        guard: () => { check(); if (owner) assertCurrent(vault, owner); },
        fetcher,
        signal: abort.signal,
      });
    } finally {
      active.delete(abort);
    }
  };

  return {
    hostCalls: { 'subscription.complete': complete },
    sharedStatus: async () => {
      const s = await auth.status();
      return {
        connected: s.connected && s.sharing,
        revision: crypto.createHash('sha256').update(JSON.stringify([revision, s.email, s.connected, s.sharing])).digest('hex'),
      };
    },
    completeShared: (args, guard, shared) => complete(args, guard, shared),
  };
}

module.exports = { registerChatGPT, completePlan, responseInput };
