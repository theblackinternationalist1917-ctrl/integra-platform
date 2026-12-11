/*
 * Settings → System One: the small, fast models that check and read for the assistant, beside the
 * language model that writes (Settings → AI).
 *
 *   Answer checking — who checks answers against their sources and edits against the request
 *   Web pages       — Expand's Iris and X-Ray read a page as it is drawn, with a snapshot to cite;
 *                     without its key, the built-in reader
 *   Search          — notes found by meaning as well as by their words
 *
 * Like the AI page it has one Save: keys are written only then, and a new verifier endpoint is
 * confirmed by the app (engineIpc.js), not by this page.
 */
import { keyRow, plainError } from './assistantSettings.js';
import { el, section, row, choose, toggle } from './settingRows.js';

const JEV_KEY = 'TYPESAFE_API_KEY';
const EXPAND_KEY = 'EXPAND_API_KEY';
/** `auto` is resolved by the engine (`verifier_kind`): Jev when its key is saved, else the
    built-in model when it is downloaded, else rules. `rules` judges nothing, so it is Off. */
const VERIFIERS = [['auto', 'Automatic'], ['local', 'Built-in model'], ['jev', 'Jev'], ['model', 'Custom model'], ['rules', 'Off']];
const READERS = [['auto', 'Automatic (Expand)'], ['builtin', 'Built-in reader']];
const DEFAULTS = { verifier: 'auto', verifier_base_url: 'http://localhost:11434/v1', verifier_model: '', verifier_key_env: '',
  web_reader: 'auto', meaning_search: true };

function input(value, placeholder) {
  const node = el('input'); node.spellcheck = false; node.value = value ?? ''; node.placeholder = placeholder; return node;
}

export async function systemOnePage(api) {
  const existing = await api.settings();
  const saved = { ...DEFAULTS, ...existing.settings };
  const values = { verifier: saved.verifier, web_reader: saved.web_reader, meaning_search: saved.meaning_search };
  const form = el('form', 'assistant-settings system-one');
  const status = el('p'); status.setAttribute('role', 'status');

  // --- answer checking
  const verify = {
    base_url: input(saved.verifier_base_url, 'http://localhost:11434/v1'),
    model: input(saved.verifier_model, 'qwen3:4b'),
    key_env: input(saved.verifier_key_env, 'None'),
  };
  const verifierKeyName = () => verify.key_env.value.trim();
  const keys = { jev: keyRow(api, () => JEV_KEY, () => 'Jev API key', refresh),
    other: keyRow(api, verifierKeyName, () => 'API key', refresh),
    expand: keyRow(api, () => EXPAND_KEY, () => 'Expand API key', refresh) };
  const state = el('small', 'verifier-local');
  let localReady = null;
  const kind = choose(VERIFIERS, values.verifier, (v) => { values.verifier = v; show(); });
  const modelRows = [row('API URL', null, verify.base_url), row('Model', null, verify.model), row('Key name', null, verify.key_env)];
  const checking = section('Answer checking',
    row('Verifier', 'Check answers against sources and edits against requests', kind), state,
    keys.jev.row, ...modelRows, keys.other.row);
  checking.classList.add('assistant-verifier');

  // --- web pages
  const reader = choose(READERS, values.web_reader, (v) => { values.web_reader = v; show(); });
  const expandNote = el('small', 'verifier-local');
  const web = section('Web pages',
    row('Reader', 'Preserve page structure and source citations', reader),
    keys.expand.row, expandNote);
  web.classList.add('system-one-web');

  // --- search
  const meaning = toggle(values.meaning_search, (on) => { values.meaning_search = on; });
  const search = section('Search', row('Semantic search', 'Find notes by meaning as well as keywords', meaning));

  function show() {
    const v = values.verifier;
    state.hidden = !['auto', 'local'].includes(v);
    state.textContent = v === 'auto'
      ? (keys.jev.saved ? 'Using Jev' : localReady ? 'Using the built-in model' : localReady === false ? 'Off: no checker available' : '')
      : (localReady ? 'Downloaded' : localReady === false ? 'Downloads 280 MB when you save' : '');
    keys.jev.row.hidden = !['auto', 'jev'].includes(v);
    for (const r of modelRows) r.hidden = v !== 'model';
    keys.other.row.hidden = v !== 'model' || !verifierKeyName();
    keys.other.relabel();
    keys.expand.row.hidden = values.web_reader !== 'auto';
    expandNote.hidden = values.web_reader !== 'auto';
    expandNote.textContent = keys.expand.saved ? 'Pages are read by Expand' : 'An Expand API key is required for this reader.';
  }
  function refresh(result) {
    const have = result?.credentials || {};
    keys.jev.show(Boolean(have[JEV_KEY])); keys.expand.show(Boolean(have[EXPAND_KEY]));
    if (verifierKeyName()) keys.other.show(Boolean(have[verifierKeyName()]));
    show();
  }
  const loadStatus = async () => {
    try { refresh(await api.credentials('credentials.status', { names: [JEV_KEY, EXPAND_KEY, verifierKeyName()].filter(Boolean) })); }
    catch (e) { status.textContent = 'Keys unavailable: ' + plainError(e); }
  };
  verify.key_env.addEventListener('change', () => { show(); loadStatus(); });
  if (api.verifier) api.verifier('verifier.status').then((r) => { localReady = Boolean(r?.local_ready); show(); }).catch(() => {});
  show(); loadStatus();

  const save = el('button', 'settings-save', 'Save'); save.type = 'submit';
  form.append(checking, web, search, save, status);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    status.textContent = 'Saving…';
    try {
      if (values.verifier === 'model' && !verify.model.value.trim()) throw new Error('Enter the verifier model.');
      const latest = await api.settings();       // the AI page may have saved since this one opened
      const settings = { ...latest.settings, ...values,
        verifier_base_url: verify.base_url.value.trim() || DEFAULTS.verifier_base_url,
        verifier_model: verify.model.value.trim(),
        verifier_key_env: values.verifier === 'model' ? verifierKeyName() : '' };
      await api.settings({ settings, providerProfiles: latest.providerProfiles });
      if (values.verifier === 'local' && localReady === false && api.verifier) {
        state.textContent = 'Downloading…';
        try { localReady = Boolean((await api.verifier('verifier.prepare'))?.local_ready); } finally { show(); }
      }
      const pending = [[keys.jev, JEV_KEY], [keys.expand, EXPAND_KEY]];
      if (settings.verifier_key_env) pending.push([keys.other, settings.verifier_key_env]);
      for (const [key, name] of pending) {
        const value = key.input.value.trim(); key.input.value = '';
        if (value) refresh(await api.credentials('credentials.set', { name, value }));
      }
      status.textContent = 'Saved';
    } catch (e) { status.textContent = plainError(e); }
  });
  form.cleanup = () => { for (const key of Object.values(keys)) key.input.value = ''; };
  return form;
}
