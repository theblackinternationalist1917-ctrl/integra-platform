'use strict';
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');

// Only explicitly selected provider credentials enter the engine. Inheriting the entire
// application environment would bypass saved-host restrictions and leak unrelated keys.
function engineEnvironment() {
  const allowed = ['PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TMPDIR', 'TERM',
    'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME',
    'INTEGRA_VERIFIER_DIR', 'INTEGRA_SEARCH_DIR', 'INTEGRA_MODELS_DIR',
    'INTEGRA_KEYCHAIN', 'INTEGRA_RUNTIME_CONFIG', 'TYPESAFE_BASE_URL',
    'INTEGRA_PROCEDURES_DIR', 'INTEGRA_WORKERS_DIR',
    // Python and PowerShell need these Windows paths; provider keys remain excluded.
    ...(process.platform === 'win32' ? ['SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'TEMP', 'TMP', 'USERPROFILE', 'USERNAME',
      'LOCALAPPDATA', 'APPDATA', 'PATHEXT', 'COMSPEC', 'HOMEDRIVE', 'HOMEPATH', 'PROCESSOR_ARCHITECTURE',
      'NUMBER_OF_PROCESSORS', 'PROGRAMFILES', 'PROGRAMDATA', 'PSMODULEPATH', 'OS'] : [])];
  return Object.fromEntries(allowed.filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]));
}

class EngineClient {
  constructor(command, { onEvent = () => {}, onHost = async () => {}, timeout = 30000, env = {}, maxMessageBytes = 32 * 1024 * 1024 } = {}) {
    if (!Array.isArray(command) || !command.length) throw new Error('Configure an Integra engine command');
    this.pending = new Map(); this.sequence = 0; this.timeout = timeout;
    this.onEvent = onEvent; this.onHost = onHost;
    this.requiresBindings = Object.hasOwn(env, 'INTEGRA_CREDENTIAL_BINDINGS');
    this.child = spawn(command[0], command.slice(1), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...engineEnvironment(), ...env } });
    this.stderr = '';
    this.child.stderr.on('data', chunk => { this.stderr = (this.stderr + chunk).slice(-2000); });
    this.child.on('error', e => this.fail(e));
    this.child.stdin.on('error', e => this.fail(e));
    this.child.on('exit', () => this.fail(new Error('Assistant engine stopped. ' + this.stderr)));
    const decoder = new StringDecoder('utf8');
    let buffer = '', bytes = 0;
    this.child.stdout.on('data', chunk => {
      if (this.failed) return;
      bytes += chunk.length;
      if (bytes > maxMessageBytes) { this.fail(new Error('Assistant protocol message exceeds the safety limit')); return; }
      buffer += decoder.write(chunk);
      for (let at; (at = buffer.indexOf('\n')) >= 0;) {
        const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
        bytes -= Buffer.byteLength(line) + 1;
        this.receive(line);
        if (this.failed) break;
      }
    });
  }
  fail(error) {
    if (this.failed) return;
    this.failed = true;
    this.child.kill();
    for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(error); }
    this.pending.clear(); if (!this.silent) this.onEvent({ type: 'unavailable', message: error.message });
  }
  write(value) {
    if (this.failed || this.child.exitCode !== null || !this.child.stdin.writable) throw new Error('Assistant engine unavailable');
    this.child.stdin.write(JSON.stringify({ v: 2, ...value }) + '\n');
  }
  request(op, args = {}, { timeout = this.timeout } = {}) {
    const id = String(++this.sequence);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Assistant request timed out')); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try { this.write({ op, id, ...args }); } catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }
  async receive(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { this.fail(new Error('Invalid assistant protocol response')); return; }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) { this.fail(new Error('Invalid assistant protocol response')); return; }
    if (msg.v !== 2) { this.fail(new Error('Assistant protocol version mismatch')); return; }
    if (msg.type === 'response') {
      const item = this.pending.get(msg.id);
      if (!item) return;
      clearTimeout(item.timer); this.pending.delete(msg.id);
      if (msg.ok) item.resolve(msg.result); else item.reject(new Error(msg.error?.message || 'Assistant refused request'));
    } else if (msg.type === 'host_request') {
      try {
        const result = await this.onHost(msg);
        this.write({ op: 'host_response', call_id: msg.call_id, session_id: msg.session_id, result });
      } catch (e) {
        try { this.write({ op: 'host_response', call_id: msg.call_id, session_id: msg.session_id, error: e.message }); } catch { /* exited */ }
      }
    } else this.onEvent(msg);
  }
  async hello() {
    try {
      const result = await this.request('hello');
      if (!result || result.protocol !== 2 || !Array.isArray(result.capabilities) || !result.capabilities.includes('host_callbacks')) throw new Error('Incompatible assistant engine');
      if (this.requiresBindings && !result.capabilities.includes('credential_bindings')) throw new Error('Update the assistant engine: credential binding support is required');
      if (this.requiresBindings && !result.capabilities.includes('gui_security_v1')) throw new Error('Update the assistant engine: GUI credential isolation support is required');
      return result;
    } catch (error) { this.close({ silent: true }); throw error; }
  }

  close({ silent = false } = {}) { this.silent = silent; this.fail(new Error('Assistant connection closed')); }
}
module.exports = { EngineClient };
