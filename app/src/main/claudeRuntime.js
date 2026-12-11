'use strict';
// Subprocess execution, prompt packing, and binary discovery for Anthropic's official Claude Code CLI.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { makePrivate } = require('./privateAcl');

// Windows needs its profile variables, or Claude Code cannot find the sign-in it stored.
const PASS = [
  'SystemRoot', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PATHEXT', 'ComSpec',
  'TEMP', 'TMP', 'USERNAME', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_GIT_BASH_PATH',
];

const SYSTEM_PROMPT = [
  'You are the reasoning model inside Integra. Continue the supplied conversation.',
  'Use only the supplied available_tools by proposing tool_calls in your structured output.',
  'Do not execute tools. Integra handles execution and permissions.',
  'Return text and an empty tool_calls array for a final answer.',
].join(' ');

function passThrough() {
  const out = {};
  for (const k of PASS) if (process.env[k]) out[k] = process.env[k];
  return out;
}

function environment(maxTokens = 4096) {
  const capped = Number.isSafeInteger(maxTokens) && maxTokens > 0 ? Math.min(maxTokens, 32768) : 4096;
  return {
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(capped),
    PATH: process.env.PATH || '',
    HOME: os.homedir(),
    TMPDIR: os.tmpdir(),
    ...passThrough(),
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1',
    CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1',
  };
}

async function runClaude({
  binary, args, input = '', directory, signal, run = spawn,
  allowFailure = false, plain = false, maxTokens = 4096, timeout = 180000, onOutput = null,
}) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const cwd = await fs.mkdtemp(path.join(directory, 'request-'));
  try {
    await makePrivate(cwd);
    return await new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Error('Claude request cancelled.'));
      let stdout = '';
      let done = false;
      const child = run(binary, args, {
        cwd,
        env: environment(maxTokens),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      const abort = () => child.kill('SIGKILL');
      const timer = setTimeout(abort, timeout);
      signal?.addEventListener('abort', abort, { once: true });
      const finish = (e, value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (e) reject(e);
        else resolve(value);
      };
      child.on('error', () => finish(new Error('Could not start Claude Code. Choose or update the official runtime.')));
      child.stdout.on('data', (b) => {
        stdout += b.toString();
        onOutput?.(stdout);
        if (stdout.length > 2 * 1024 * 1024) {
          abort();
          finish(new Error('Claude response is too large.'));
        }
      });
      child.stderr.on('data', (b) => { if (onOutput) onOutput(b.toString()); });
      child.on('close', (code) => {
        if (signal?.aborted) return finish(new Error('Claude request cancelled.'));
        if (code && !allowFailure) {
          return finish(new Error('Claude Code could not complete this request. Check sign-in and subscription limits.'));
        }
        if (plain) return finish(null, { ok: code === 0 });
        try { finish(null, JSON.parse(stdout)); }
        catch { finish(new Error('Claude Code returned no valid response. Update it and try again.')); }
      });
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
}

function inference(args) {
  if (typeof args.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(args.model) || !Array.isArray(args.messages)) {
    throw new Error('Choose a Claude model.');
  }
  const names = (args.tools || []).map((t) => t.function.name);
  const schema = {
    type: 'object',
    properties: {
      text: { type: 'string' },
      tool_calls: {
        type: 'array',
        maxItems: 8,
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', ...(names.length ? { enum: names } : {}) },
            arguments: { type: 'object' },
          },
          required: ['name', 'arguments'],
          additionalProperties: false,
        },
      },
    },
    required: ['text', 'tool_calls'],
    additionalProperties: false,
  };
  const input = JSON.stringify({ conversation: args.messages, available_tools: args.tools || [] });
  if (input.length > 2 * 1024 * 1024) throw new Error('The AI request is too large.');
  return {
    input,
    maxTokens: args.max_tokens || 4096,
    args: [
      '-p', '--restricted', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
      '--disallowedTools', 'mcp__*', '--setting-sources', '', '--no-session-persistence',
      '--output-format', 'json', '--model', args.model, '--max-turns', '3',
      '--system-prompt', SYSTEM_PROMPT, '--json-schema', JSON.stringify(schema),
    ],
  };
}

function unpack(result, args) {
  if (result.is_error || result.subtype !== 'success' || !result.structured_output) {
    throw new Error('Claude could not complete a structured response.');
  }
  const v = result.structured_output;
  const names = new Set((args.tools || []).map((t) => t.function.name));
  const invalidCall = (c) =>
    !names.has(c.name) || !c.arguments || typeof c.arguments !== 'object' || Array.isArray(c.arguments);
  if (typeof v.text !== 'string' || !Array.isArray(v.tool_calls) || v.tool_calls.length > 8 || v.tool_calls.some(invalidCall)) {
    throw new Error('Claude returned an invalid tool proposal.');
  }
  return {
    text: v.text,
    tool_calls: v.tool_calls.map((c) => ({
      id: 'claude_' + crypto.randomUUID().replaceAll('-', ''),
      name: c.name,
      arguments: c.arguments,
    })),
    model: args.model,
    input_tokens: result.usage?.input_tokens || 0,
    output_tokens: result.usage?.output_tokens || 0,
    tokens_complete: Boolean(result.usage),
    finish_reason: v.tool_calls.length ? 'tool_calls' : 'stop',
  };
}

const newestFirst = (a, b) => {
  const x = a.split(/[.-]/).map(Number);
  const y = b.split(/[.-]/).map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (y[i] || 0) - (x[i] || 0);
    if (d) return d;
  }
  return 0;
};

async function findBinary() {
  const win = process.platform === 'win32';
  const exe = win ? 'claude.exe' : 'claude';
  const home = os.homedir();
  const isFile = (p) => fs.stat(p).then((s) => s.isFile(), () => false);
  const candidates = [
    ...(process.resourcesPath ? [path.join(process.resourcesPath, 'claude', exe)] : []),
    path.join(home, '.local', 'bin', exe), // official installer (claude.ai/install.ps1 / install.sh)
    ...String(process.env.PATH || '').split(path.delimiter).filter((p) => path.isAbsolute(p)).map((p) => path.join(p, exe)),
    ...(win && process.env.APPDATA ? [path.join(process.env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')] : []),
    path.join(home, '.local/share/integra-claude/node_modules/@anthropic-ai/claude-code/bin', exe),
  ];
  // The Claude desktop app keeps its own copy of Claude Code; use it as a last resort.
  if (win && process.env.APPDATA) {
    const root = path.join(process.env.APPDATA, 'Claude', 'claude-code');
    try {
      for (const v of (await fs.readdir(root)).sort(newestFirst)) candidates.push(path.join(root, v, 'claude.exe'));
    } catch { /* desktop app not installed */ }
  }
  for (const p of candidates) if (await isFile(p)) return fs.realpath(p);
  return null;
}

const resolveBinary = (filePath) => fs.realpath(filePath);

async function installClaude({ signal, run = spawn }) {
  const win = process.platform === 'win32';
  const [cmd, args] = win
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex']]
    : ['/bin/bash', ['-c', 'curl -fsSL https://claude.ai/install.sh | bash']];
  await new Promise((resolve, reject) => {
    const child = run(cmd, args, { env: process.env, stdio: 'ignore', windowsHide: true });
    const abort = () => child.kill();
    const timer = setTimeout(abort, 600000);
    signal?.addEventListener('abort', abort, { once: true });
    const done = (e) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (e) reject(e);
      else resolve();
    };
    child.on('error', () => done(new Error('Could not start the Claude Code installer.')));
    child.on('close', (code) => done(
      signal?.aborted
        ? new Error('Claude Code install cancelled.')
        : code
          ? new Error('The Claude Code installer failed. Install it from claude.com/code, then try again.')
          : null,
    ));
  });
}

module.exports = { runClaude, inference, unpack, environment, findBinary, resolveBinary, installClaude };
