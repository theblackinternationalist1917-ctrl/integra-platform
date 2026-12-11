/* Role controls save the configuration the runtime executes, not hypothetical report pins. */
import { el, section, row, choose, button, plainError } from './settingRows.js';
import { picker } from './aiSettingsParts.js';
import { modelChoices } from './assistantSettings.js';

const CHECKERS = [['auto', 'Automatic'], ['local', 'Built-in model'], ['jev', 'Jev'], ['rules', 'Off']];
const JOBS = [['main', 'Main model'], ['goals', 'Apple Intelligence for Goals'], ['build', 'Apple Intelligence for Auto'], ['both', 'Apple Intelligence for Goals and Auto']];
const LIMITS = [['6', 'Short (6 requests)'], ['12', 'Standard (12 requests)'], ['24', 'Long (24 requests)'], ['0', 'No limit']];
const NAMES = { orchestration: 'Planning and tools', generation: 'Writing', validation: 'Answer checking' };

export async function modelRolesPage(api, navigate = () => {}) {
  const existing = await api.settings();
  const saved = existing.settings;
  const page = el('form', 'assistant-settings model-roles');
  const status = el('p'); status.setAttribute('role', 'status');
  const report = el('div', 'role-report'); report.setAttribute('aria-live', 'polite');
  const selected = saved.apple_goals ? saved.apple_build ? 'both' : 'goals' : saved.apple_build ? 'build' : 'main';
  const checkers = [...CHECKERS];
  if (saved.verifier === 'model') checkers.push(['model', 'Configured checking model']);
  const researchModel = picker('Helper model', () => modelChoices(saved), { none: 'Same as main model' });
  researchModel.value = saved.research_model || '';
  const limits = [...LIMITS], savedLimit = String(saved.research_max_requests ?? 12);
  if (!limits.some(([v]) => v === savedLimit)) limits.push([savedLimit, `Up to ${savedLimit} model requests`]);
  const researchLimit = choose(limits, savedLimit, () => {}); researchLimit.setAttribute('aria-label', 'Task length');
  const save = el('button', 'settings-save', 'Save'); save.type = 'submit';
  page.append(section('Main model', row(saved.model || 'No main model selected',
    'Coordinates work and handles ordinary requests. Helpers use the model below; recovery uses the configured fallback. No decision model routes assignments.', button('Configure', () => navigate('ai')))),
  section('Delegation', researchModel.row, row('Task limit', 'Shared request limit for substantial tasks, including helpers.', researchLimit)),
  section('Generation', row(JOBS.find(([id]) => id === selected)[1],
    'Configure generation in Provider and instructions.', button('Configure', () => navigate('ai')))),
  section('Validation', row(checkers.find(([id]) => id === (saved.verifier || 'auto'))?.[1] || saved.verifier,
    'Optional source checking is independent of model routing.',
    button('Configure', () => navigate('systemOne')))),
  save, status, report);
  let reading = 0, disposed = false;
  async function refresh() {
    const mine = ++reading; report.replaceChildren(el('p', null, 'Checking saved role settings…'));
    try {
      if (!api.roles) throw new Error('This build does not expose model-role status.');
      const result = await api.roles();
      if (disposed || mine !== reading) return;
      report.replaceChildren();
      for (const role of result.roles || []) {
        const block = el('article');
        block.append(el('strong', null, NAMES[role.role] || role.role),
          el('p', null, role.ready ? `${role.model || role.backend} · available` : 'Unavailable'),
          el('small', null, [role.reason, role.limits].filter(Boolean).join(' ')));
        if (role.fallback) block.append(el('small', null, `Fallback: ${role.fallback.model || role.fallback.backend}${role.fallback.partial ? ' (limited)' : ''}. ${role.fallback.limits || ''}`));
        report.append(block);
      }
      for (const note of result.notes || []) report.append(el('small', null, note));
      report.append(el('small', null, 'Status reflects saved settings and local availability.'));
    } catch (error) { if (!disposed && mine === reading) report.replaceChildren(el('p', null, 'Role status unavailable: ' + plainError(error))); }
  }
  page.addEventListener('submit', async event => {
    event.preventDefault(); save.disabled = true; status.textContent = 'Saving…';
    try {
      const latest = await api.settings();
      await api.settings({ settings: { ...latest.settings,
        research_model: researchModel.value, research_max_requests: Number(researchLimit.value) },
        providerProfiles: latest.providerProfiles });
      status.textContent = 'Saved'; await refresh();
    } catch (error) { status.textContent = plainError(error); }
    finally { save.disabled = false; }
  });
  page.append(button('Refresh status', refresh));
  page.cleanup = () => { disposed = true; reading++; };
  refresh();
  return page;
}
