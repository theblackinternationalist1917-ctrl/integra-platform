/* Provider settings are data; keys go to a private local file and never come back. */
import { subscriptionSettings } from './subscriptionSettings.js';
import { appleSection } from './appleSettings.js';
import { localModelsSection } from './localModelsSettings.js';
import { picker, section } from './aiSettingsParts.js';
import { CONNECTIONS, connectionChoice, profileOf, modelLabel } from './aiConnections.js';
import { plainError } from './dom.js';
export { plainError };

function field(label, input) {
  const row = document.createElement('label'); row.textContent = label; row.append(input); return row;
}

/**
 * One key: a password field that is only ever written, beside its saved status.
 * The saved value is never read back — the engine answers presence, not content.
 */
export function keyRow(api, nameOf, label, onChange) {
  const input = document.createElement('input');
  Object.assign(input, { type: 'password', autocomplete: 'off', spellcheck: false, placeholder: 'Enter API key' });
  const state = document.createElement('small');
  const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Remove'; remove.hidden = true;
  remove.addEventListener('click', async () => {
    try { onChange(await api.credentials('credentials.delete', { name: nameOf() })); }
    catch (e) { state.textContent = plainError(e); }
  });
  const row = field(label(), input); row.className = 'key-row'; row.append(state, remove);
  return {
    row, input, saved: null,
    relabel() { row.firstChild.textContent = label(); },
    show(saved) { this.saved = saved; state.textContent = saved ? 'Saved' : 'Not saved'; remove.hidden = !saved; },
  };
}

const catalogCache = new Map();
const fallbackModels = settings => settings.provider === 'opencode'
  ? [['qwen3.8-max', 'Qwen 3.8 Max'], ['glm-5.3', 'GLM 5.3']]
  : settings.model ? [[settings.model, settings.model]] : [];
/** Shared with Model roles; IDs remain editable when a service has no discovery endpoint. */
export const modelChoices = settings => catalogCache.get(settings.base_url)?.map(m => [m.id, modelLabel(m)]) || fallbackModels(settings);

function input(value, placeholder = '') {
  const el = document.createElement('input'); el.spellcheck = false; el.value = value ?? ''; el.placeholder = placeholder; return el;
}

/**
 * The assistant's fields — keys, provider, model — and how to save them. Who checks its work is
 * Settings → System One (systemOneSettings.js).
 *
 * Shared by the Settings window and the launcher's Auto step, so the two can never offer
 * different fields or save them differently. `api` is `{settings, credentials}`: the main
 * window's bridge, or the launcher's, which reach the same main-process operations.
 *
 * @returns {{element: HTMLElement, save: () => Promise<void>, focus: () => void,
 *   providerKey: () => boolean|null, clear: () => void}}
 */
export async function settingsForm(api) {
  const existing = await api.settings();
  const element = document.createElement('div'); element.className = 'assistant-fields';
  const original = { ...CONNECTIONS.opencode, ...existing.settings };
  const profiles = { ...existing.providerProfiles };
  let selected = connectionChoice(original), loaded = { ...original }, disposed = false, revision = 0, saving = false;
  profiles[selected] = profileOf(original);
  const service = document.createElement('select'); service.setAttribute('aria-label', 'Provider');
  for (const [value, preset] of Object.entries(CONNECTIONS)) {
    const option = document.createElement('option'); option.value = value; option.textContent = preset.label; service.append(option);
  }
  service.value = selected;
  const base = input(original.base_url, 'https://api.example.com/v1'); base.setAttribute('aria-label', 'API URL');
  const models = () => modelChoices({ ...loaded, base_url: base.value.trim() });
  const model = picker('Model', models, { placeholder: 'Model ID' }); model.value = original.model;
  const fallback = picker('Fallback model', models, { none: 'Same as main model' }); fallback.value = original.escalation_model || '';
  const tools = document.createElement('select'); tools.setAttribute('aria-label', 'Tool support');
  for (const [value, label] of [['auto', 'Automatic'], ['true', 'Supported'], ['false', 'Not supported']]) {
    const option = document.createElement('option'); option.value = value; option.textContent = label; tools.append(option);
  }
  tools.value = original.provider_tools === undefined ? 'auto' : String(original.provider_tools);
  model.row.addEventListener('change', () => { tools.value = 'auto'; });
  const providerName = () => loaded.key_env;
  const refresh = result => provider.show(Boolean(result?.credentials?.[providerName()]));
  const provider = keyRow(api, providerName, () => 'API key', refresh);
  const privacy = document.createElement('p'); privacy.textContent = 'API keys are stored securely on this device and are not displayed.';
  const endpointRow = field('API URL', base);
  const localNote = document.createElement('p');
  const kernelOptIn = document.createElement('input');
  kernelOptIn.type = 'checkbox';
  kernelOptIn.checked = original.harness === 'kernel';
  const kernelRow = field('Use experimental assistant kernel', kernelOptIn);
  const status = document.createElement('small'); status.setAttribute('role', 'status');
  const discover = document.createElement('button'); discover.type = 'button'; discover.textContent = 'Refresh models';
  discover.title = 'Save connection changes and refresh models.';
  const keys = document.createElement('div'); keys.className = 'ai-service';
  keys.append(field('Provider', service), endpointRow, provider.row, privacy, localNote, kernelRow, model.row, discover, status);
  element.append(keys);
  const subscriptions=api.subscriptions?subscriptionSettings(api,{useModel:choices=>{catalogCache.set(base.value.trim(),choices);if(!model.value)model.value=choices[0].id;model.value=model.value;},onError:e=>{status.textContent=plainError(e);}}):null;
  if(subscriptions)keys.append(subscriptions.el);
  const apple = appleSection(api, existing.settings);
  const beforeLocal = () => {
    const choice = profiles.__before_local?.choice;
    return Object.hasOwn(CONNECTIONS, choice) && choice !== 'local' ? choice : 'opencode';
  };
  const switchTo = choice => { service.value = choice; service.dispatchEvent(new Event('change')); };
  const downloads = localModelsSection(api, {
    async use(id) {
      if (selected !== 'local') {
        profiles.__before_local = { choice: selected };
        switchTo('local');
      }
      model.value = id; showProvider(); await form.save();
    },
    async removed(id) {
      if (selected !== 'local' || model.value !== id) return;
      switchTo(beforeLocal()); showProvider(); await form.save();
    },
    inUse: id => selected === 'local' && model.value === id,
  });
  const advanced = document.createElement('div'); advanced.className = 'ai-advanced';
  advanced.append(fallback.row, field('Tool support', tools));
  const capture = () => {
    const value = { ...loaded, base_url: base.value.trim(), model: model.value, escalation_model: fallback.value };
    delete value.provider_tools;
    if (tools.value !== 'auto') value.provider_tools = tools.value === 'true';
    return value;
  };
  function showProvider() {
    const local = selected === 'local';
    for (const row of [endpointRow, provider.row, privacy, model.row, discover, status, advanced]) row.hidden = local;
    const plan=['chatgpt-plan','claude-plan'].includes(selected);
    if(subscriptions){subscriptions.el.hidden=!plan;if(plan){subscriptions.setProvider(selected);}if(plan)subscriptions.refresh().catch(e=>{status.textContent=plainError(e);});}
    if(plan)for(const row of [endpointRow,provider.row,privacy,discover])row.hidden=true;
    localNote.hidden = !local;
    kernelRow.hidden = selected !== 'local';
    const name = downloads.names()[model.value];
    localNote.textContent = name ? `Using ${name} on this computer.` : 'Choose a model under Local models.';
    downloads.refresh?.();
  }
  if (apple.element.nodeType === Node.ELEMENT_NODE) advanced.append(section('Apple Intelligence', [apple.element]));
  element.append(section('Local models', [downloads.element]), section('Advanced', [advanced]));
  if (api.forgetSkills) {
    const reset = document.createElement('button'); reset.type = 'button'; reset.textContent = 'Reset skill approvals';
    reset.addEventListener('click', async () => {
      reset.disabled = true;
      try { await api.forgetSkills(); reset.textContent = 'Skill approvals cleared'; }
      catch (e) { reset.textContent = plainError(e); }
      finally { reset.disabled = false; }
    });
    advanced.append(reset);
  }
  async function loadStatus() {
    if (selected === 'local') return;
    const name = providerName(), mine = revision;
    provider.show(false);
    try {
      const result = await api.credentials('credentials.status', { names: [name] });
      if (!disposed && mine === revision) refresh(result);
    } catch (e) { if (!disposed && mine === revision) { provider.saved = null; status.textContent = plainError(e); } }
  }
  async function loadModels() {
    if (!api.providerModels || ['local','chatgpt-plan','claude-plan'].includes(selected)) return;
    const mine = revision, endpoint = base.value.trim();
    discover.disabled = true; status.textContent = 'Loading models…';
    try {
      const result = await api.providerModels();
      if (disposed || mine !== revision || endpoint !== base.value.trim() || result.base_url !== endpoint) return;
      catalogCache.set(endpoint, result.models);
      model.value = model.value; fallback.value = fallback.value;
      status.textContent = result.models.length ? `${result.models.length} models available. Choose a model and save.` : 'No models returned. Enter a model ID.';
    } catch (e) { if (!disposed && mine === revision) status.textContent = plainError(e) + ' You can also enter a model ID.'; }
    finally { if (mine === revision) discover.disabled = false; }
  }
  service.addEventListener('change', () => {
    profiles[selected] = profileOf(capture());
    selected = service.value; revision++;
    loaded = { ...CONNECTIONS[selected], ...profiles[selected] };
    base.value = loaded.base_url; model.value = loaded.model; fallback.value = loaded.escalation_model || '';
    tools.value = loaded.provider_tools === undefined ? 'auto' : String(loaded.provider_tools);
    // A pasted key must never follow a switch to a different host.
    provider.input.value = ''; status.textContent = ''; discover.disabled = false;
    loadStatus(); showProvider();
  });
  base.addEventListener('input', () => { revision++; discover.disabled = false; status.textContent = ''; });
  const form = {
    element,
    focus: () => provider.input.focus(),
    providerKey: () => ['local','chatgpt-plan','claude-plan'].includes(selected) || provider.input.value.trim() ? true : provider.saved,
    localModel: () => selected === 'local' ? downloads.names()[model.value] || null : null,
    endpoint: () => base.value.trim(), model: () => model.value.trim(), buildsAlone: () => apple.buildsAlone(),
    clear() { disposed = true; revision++; provider.input.value = ''; downloads.stop?.(); },
    async save() {
      if (saving) throw new Error('A connection is already being saved.');
      if (selected === 'local' && !downloads.installed?.().some(m => m.id === model.value)) throw new Error('Choose a downloaded model first.');
      const choice = selected, snapshot = capture(), name = providerName(), value = provider.input.value.trim(), mine = revision;
      const autoTools = tools.value === 'auto', appleValues = apple.values(), useKernel = kernelOptIn.checked;
      saving = true; service.disabled = true; base.disabled = true;
      try {
        const latest = await api.settings();
        const settings = { ...latest.settings, ...profileOf(snapshot), provider: CONNECTIONS[choice].provider, ...appleValues };
        if (choice === 'local') settings.harness = useKernel ? 'kernel' : 'legacy';
        // Capabilities and deployment controls belong to a connection, never the previous provider.
        delete settings.provider_tools; delete settings.chutes_id;
        let host = '';
        try { host = new URL(snapshot.base_url).hostname; } catch { throw new Error('Enter a valid API URL.'); }
        if (snapshot.chutes_id && loaded.base_url === snapshot.base_url && (host === 'chutes.ai' || host.endsWith('.chutes.ai'))) settings.chutes_id = snapshot.chutes_id;
        if (!autoTools) settings.provider_tools = snapshot.provider_tools;
        else {
          const info = catalogCache.get(snapshot.base_url)?.find(m => m.id === snapshot.model);
          if (typeof info?.tools === 'boolean') settings.provider_tools = info.tools;
        }
        if (snapshot.base_url !== original.base_url || choice !== connectionChoice(original)) settings.research_model = snapshot.research_model || '';
        profiles[choice] = profileOf(settings);
        await api.settings({ settings, providerProfiles: profiles });
        if (value) {
          const result = await api.credentials('credentials.set', { name, value });
          if (!disposed && mine === revision) { refresh(result); if (provider.input.value.trim() === value) provider.input.value = ''; }
        }
      } finally { saving = false; service.disabled = false; base.disabled = false; }
    },
  };
  discover.addEventListener('click', async () => {
    discover.disabled = true;
    try {
      const latest = (await api.settings()).settings;
      if (latest.base_url !== base.value.trim() || latest.key_env !== providerName()
        || latest.provider !== CONNECTIONS[selected].provider || provider.input.value.trim()) await form.save();
      await loadModels();
    }
    catch (e) { status.textContent = plainError(e); }
    finally { discover.disabled = false; }
  });
  showProvider(); loadStatus();
  // Merely opening Settings makes no provider network request. Discovery is explicit.
  return form;
}
