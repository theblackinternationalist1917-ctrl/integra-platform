/* Provider names are connection presets; every remote service uses the same controls. */
export const CONNECTIONS = {
  'claude-plan': {label:'Claude subscription',provider:'claude-plan',base_url:'https://claude.ai',key_env:'CLAUDE_PLAN_TOKEN',model:'sonnet',provider_tools:true},
  'chatgpt-plan': {label:'ChatGPT plan',provider:'chatgpt-plan',base_url:'https://api.openai.com/v1',key_env:'CHATGPT_PLAN_TOKEN',model:'',provider_tools:true},
  opencode: { label: 'OpenCode Go', provider: 'opencode', base_url: 'https://opencode.ai/zen/go/v1', key_env: 'OPENCODE_GO_API_KEY', model: 'qwen3.8-max' },
  deepseek: { label: 'DeepSeek', provider: 'openai-compatible', base_url: 'https://api.deepseek.com', key_env: 'DEEPSEEK_API_KEY', model: 'deepseek-flash' },
  venice: { label: 'Venice', provider: 'openai-compatible', base_url: 'https://api.venice.ai/api/v1', key_env: 'VENICE_API_KEY', model: '' },
  'openai-compatible': { label: 'Custom connection', provider: 'openai-compatible', base_url: '', key_env: 'SERVICE_API_KEY', model: '' },
  local: { label: 'Local model (llama.cpp)', provider: 'local', base_url: 'http://127.0.0.1:1/v1', key_env: 'LOCAL_MODEL_KEY', model: '' },
};

export function connectionChoice(settings) {
  if(['chatgpt-plan','claude-plan'].includes(settings.provider))return settings.provider;
  if (settings.provider === 'local') return 'local';
  try {
    const host = new URL(settings.base_url).hostname;
    if (host === 'api.venice.ai') return 'venice';
    if (host === 'api.deepseek.com') return 'deepseek';
  } catch { /* Custom connections remain editable. */ }
  return settings.provider === 'opencode' ? 'opencode' : 'openai-compatible';
}

export const PROFILE_FIELDS = ['base_url', 'key_env', 'model', 'escalation_model', 'research_model', 'provider_tools', 'chutes_id'];
export const profileOf = settings => Object.fromEntries(PROFILE_FIELDS.filter(k => settings[k] !== undefined).map(k => [k, settings[k]]));
export const modelLabel = model => `${model.name}${model.privacy ? ` · ${model.privacy}` : ''}${model.tools === false ? ' · no tools' : ''}`;
