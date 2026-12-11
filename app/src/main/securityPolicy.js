'use strict';
const fs = require('node:fs');
const { endpointHost, checkName } = require('./localCredentials');
const UI_PREFS = new Set(['treeStyle', 'palette', 'theme', 'layout', 'density', 'zoom', 'leftWidth', 'rightWidth', 'keybindings', 'fonts', 'replies', 'logo', 'editor', 'pdfExport', 'titleFormat', 'textFormat', 'webSaveFolder', 'newsSaveFolder', 'moduleStrip', 'panelPage']);
const STRINGS = new Set(['provider', 'base_url', 'key_env', 'model', 'escalation_model', 'research_model', 'verifier', 'verifier_base_url', 'verifier_model', 'verifier_key_env', 'web_reader', 'chutes_id', 'harness']);
const FLAGS = new Set(['provider_tools', 'meaning_search', 'verifier_cascade', 'apple_goals', 'apple_build']);
const INTEGERS = new Set(['max_turns', 'max_recoveries', 'max_same_retries', 'max_input_chars', 'max_output_tokens', 'max_turn_tokens', 'max_tool_chars', 'research_max_requests']);
const UNLIMITED = new Set(['max_turns', 'max_input_chars', 'max_turn_tokens', 'turn_timeout', 'research_max_requests']);
const NUMBERS = new Set(['timeout', 'turn_timeout', 'shell_timeout', 'jev_timeout']);
const HOST_ONLY = new Set(['trace_path', 'local_model_path', 'capture_content']);
function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || JSON.stringify(value).length > 65536)
    throw new Error('Invalid ' + label);
  return value;
}
function uiPreferences(value) {
  object(value, 'preferences');
  for (const [key, item] of Object.entries(value)) {
    if (!UI_PREFS.has(key)) throw new Error('Preference is not editable here: ' + key);
    if (item === null) continue; // reset a preference
    if (key.endsWith('SaveFolder')) { value[key] = require('./saveFolders').cleanFolder(item); continue; } // a folder inside the vault, or ''
    if (key === 'moduleStrip' && !['auto', 'always'].includes(item)) throw new Error('Invalid module strip mode');
    if (key === 'panelPage' && !/^[a-z]{1,32}$/.test(item)) throw new Error('Invalid panel page id');
    if (key === 'zoom' ? !Number.isFinite(item) || item < 0.8 || item > 1.6
      : ['keybindings', 'fonts', 'editor', 'pdfExport', 'titleFormat', 'textFormat'].includes(key) ? !item || typeof item !== 'object' || Array.isArray(item)
      : typeof item !== 'string' || item.length > 1024) throw new Error('Invalid preference: ' + key);
  }
  return { ...value };
}
/** Only this explicit schema can enter the runtime from a renderer or saved preferences. */
function assistantSettings(value, { stored = false } = {}) {
  object(value, 'assistant settings');
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (HOST_ONLY.has(key)) {
      if (!stored && item !== '' && item !== false && item !== null)
        throw new Error('This assistant setting is controlled by the application: ' + key);
      continue;
    }
    if (STRINGS.has(key)) {
      if (typeof item !== 'string' || item.length > 2048 || /[\0\r\n]/.test(item)) throw new Error('Invalid setting: ' + key);
    } else if (FLAGS.has(key)) {
      if (typeof item !== 'boolean') throw new Error('Invalid setting: ' + key);
    } else if (INTEGERS.has(key) || NUMBERS.has(key)) {
      if (!Number.isFinite(item) || item < (UNLIMITED.has(key) ? 0 : Number.MIN_VALUE) || item > 10000000 || (INTEGERS.has(key) && !Number.isInteger(item))) throw new Error('Invalid setting: ' + key);
    } else throw new Error('Unknown assistant setting: ' + key);
    out[key] = item;
  }
  if (stored && out.provider === 'summit') {
    // Keep the former local connection local. A CREST profile needs a new model selection.
    Object.assign(out, {
      provider: 'local', base_url: 'http://127.0.0.1:1/v1', key_env: 'LOCAL_MODEL_KEY',
      model: /^red-(?:0\.8|4)b-v8$/.test(out.model || '') ? '' : out.model || '',
      escalation_model: '', research_model: '',
    });
    delete out.provider_tools;
    delete out.chutes_id;
  }
  if (out.provider && !['local', 'opencode', 'openai-compatible','chatgpt-plan','claude-plan'].includes(out.provider)) throw new Error('Invalid provider');
  if (out.harness !== undefined && !['legacy', 'kernel'].includes(out.harness)) throw new Error('Invalid assistant harness');
  if (out.verifier && !['auto', 'local', 'model', 'jev', 'rules'].includes(out.verifier)) throw new Error('Invalid verifier');
  if (out.web_reader && !['auto', 'builtin'].includes(out.web_reader)) throw new Error('Invalid web reader');
  if (out.key_env) checkName(out.key_env);
  if (out.verifier_key_env) checkName(out.verifier_key_env);
  if (out.base_url) endpointHost(out.base_url);
  if (out.verifier === 'model') endpointHost(out.verifier_base_url);
  return out;
}
function permissionRequest(value) {
  object(value, 'permission request');
  const allowed = new Set(['command', 'cwd', 'url', 'reason']);
  for (const [key, item] of Object.entries(value)) {
    if (!allowed.has(key) || typeof item !== 'string' || item.length > 16000)
      throw new Error('Invalid permission request');
  }
  if (Boolean(value.command) === Boolean(value.url)) throw new Error('An approval must identify one action');
  return { ...value };
}
const displayAction = value => String(value || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

function externalIdentity(file) {
  const real = fs.realpathSync.native(file), stat = fs.statSync(real);
  return { real, dev: stat.dev, ino: stat.ino, size: stat.size, mtime: stat.mtimeMs, file: stat.isFile() };
}
async function confirmExternalOpen(dialog, window, file) {
  const before = externalIdentity(file);
  if (!before.file || !/\.(md|markdown|txt|pdf|png|jpe?g|gif|webp|avif|bmp|mp3|m4a|wav|mp4|m4v|mov|ogg|flac)$/i.test(file)) {
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning', buttons: ['Cancel', 'Open file'], defaultId: 0, cancelId: 0,
      message: 'Open this file outside Integra?', detail: `${file}\n\nIts associated application may execute code. Only open it if you trust it.`,
    });
    if (response !== 1) throw new Error('Opening file cancelled');
  }
  if (JSON.stringify(externalIdentity(file)) !== JSON.stringify(before)) throw new Error('File changed during confirmation; try again');
  return before.real;
}
module.exports = { uiPreferences, assistantSettings, confirmExternalOpen, permissionRequest, displayAction };
