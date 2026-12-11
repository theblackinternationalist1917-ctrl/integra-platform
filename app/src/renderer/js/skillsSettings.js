/* Settings → Skills: the SKILL.md folders for this vault and for all vaults, edited in place (skillFiles.js). */
import { el, button, section, choose, plainError } from './settingRows.js';

const SCOPES = [['vault', 'This vault'], ['app', 'All vaults']];

export function skillsPage(api) {
  const page = el('div', 'skills-page');
  const status = el('p'); status.setAttribute('role', 'status');
  const content = el('div');
  const create = button('New skill', () => { content.querySelector('[data-skill="new"]')?.remove(); content.prepend(editor()); });
  create.dataset.action = 'new-skill';
  page.append(create, status, content);
  let disposed = false;

  function editor(skill = null) {
    const form = el('form', 'skill-editor'); form.dataset.skill = skill ? `${skill.scope}/${skill.name}` : 'new';
    const input = (label, value, max) => {
      const wrap = el('label', 'procedure-field'), field = el('input');
      field.value = value; field.maxLength = max; field.required = true; field.setAttribute('aria-label', label);
      wrap.append(el('span', null, label), field); return [wrap, field];
    };
    const [nameRow, name] = input('Name', skill?.name || '', 64);
    name.placeholder = 'summarize-notes'; name.pattern = '[a-z0-9][a-z0-9\\-]*'; name.spellcheck = false;
    const [whenRow, when] = input('Description', skill?.description || '', 500);
    when.placeholder = 'Summarize a long note';
    const bodyRow = el('label', 'procedure-field'), body = el('textarea');
    body.rows = 8; body.maxLength = 16000; body.required = true; body.value = skill?.body || '';
    body.setAttribute('aria-label', 'Instructions'); bodyRow.append(el('span', null, 'Instructions'), body);
    const scope = choose(SCOPES, skill?.scope || 'vault', () => {}); scope.setAttribute('aria-label', 'Scope');
    const scopeRow = el('label', 'procedure-field'); scopeRow.append(el('span', null, 'Scope'), scope);
    const save = el('button', 'settings-save', skill ? 'Save' : 'Add skill'); save.type = 'submit';
    const actions = el('div', 'instruction-actions'); actions.append(save);
    if (skill) actions.append(button('Remove', () => run(() => api.skills.remove({ name: skill.name, scope: skill.scope }), `Removed /${skill.name} — it is in the Trash.`)));
    else actions.append(button('Cancel', () => form.remove()));
    form.append(nameRow, whenRow, bodyRow, scopeRow, actions);
    form.addEventListener('submit', e => {
      e.preventDefault();
      run(() => api.skills.save({ name: name.value.trim(), description: when.value, body: body.value, scope: scope.value },
        skill ? { name: skill.name, scope: skill.scope } : null), 'Saved.');
    });
    if (!skill) setTimeout(() => name.focus());
    return form;
  }

  async function run(action, done) {
    page.querySelectorAll('button, input, textarea, select').forEach(c => { c.disabled = true; });
    try { const result = await action(); if (!disposed) { render(result); status.textContent = done; } }
    catch (error) { if (!disposed) status.textContent = plainError(error); }
    finally { if (!disposed) page.querySelectorAll('button, input, textarea, select').forEach(c => { c.disabled = false; }); }
  }

  function render({ skills }) {
    content.replaceChildren();
    if (!skills.length) content.append(el('p', 'rules-empty', 'No saved skills. Add a skill to use it with / or matching requests.'));
    for (const [scope, title] of SCOPES) {
      const rows = skills.filter(s => s.scope === scope);
      if (!rows.length) continue;
      const box = section(title);
      for (const skill of rows) {
        const item = el('details', 'skill-item'); item.dataset.skillName = skill.name;
        const summary = el('summary'); summary.append(el('strong', null, `/${skill.name}`), el('span', 'skill-when', ` — ${skill.description}`));
        item.append(summary, editor(skill)); box.append(item);
      }
      content.append(box);
    }
  }

  api.skills.list().then(r => { if (!disposed) render(r); }, e => { if (!disposed) status.textContent = plainError(e); });
  page.cleanup = () => { disposed = true; };
  return page;
}
