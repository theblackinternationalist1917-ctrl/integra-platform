/* Private standing instructions and the separate directions for the current conversation. */
import { el, button, section, choose, plainError } from './settingRows.js';

const SCOPES = [['vault', 'This vault'], ['app', 'All vaults']];

export function instructionsPage(api) {
  const page = el('div', 'instructions-page');
  const notice = el('p', 'instructions-notice'); notice.setAttribute('role', 'status');
  const content = el('div');
  let snapshot = null, version = 0, disposed = false, locked = false;
  const active = () => !disposed && !locked;
  const reload = button('Reload', () => load()); reload.hidden = true;
  page.append(notice, reload, content);

  let drafts = new Map();
  function editor(rule = null) {
    const form = el('form', 'instruction-editor');
    form.dataset.instructionId = rule?.id || 'new';
    form.baseline = { text: rule?.text || '', scope: rule?.scope || 'vault' };
    const draft = drafts.get(form.dataset.instructionId);
    const text = el('textarea'); text.rows = 3; text.maxLength = 8000;
    text.value = draft?.text ?? rule?.text ?? ''; text.placeholder = 'Enter an instruction';
    text.setAttribute('aria-label', rule ? 'Saved instruction' : 'New instruction');
    const scope = choose(SCOPES, draft?.scope || rule?.scope || 'vault', () => {});
    scope.setAttribute('aria-label', 'Instruction scope');
    const status = el('small'); status.setAttribute('role', 'status');
    const actions = el('div', 'instruction-actions');
    const save = el('button', 'settings-save', rule ? 'Save changes' : 'Add instruction'); save.type = 'submit';
    const controls = [text, scope, save];
    const run = async action => {
      if (!active()) return;
      controls.forEach(c => { c.disabled = true; });
      status.textContent = 'Saving…';
      const mine = version;
      try {
        const next = await action();
        if (active() && mine === version) { snapshot = next; render(form.dataset.instructionId); notice.textContent = 'Saved'; }
      } catch (error) { if (active() && mine === version) status.textContent = plainError(error) + ' Your text is kept here; reload before retrying a stale edit.'; }
      finally { if (active() && mine === version) controls.forEach(c => { c.disabled = false; }); }
    };
    actions.append(scope, save);
    if (rule) {
      const forget = button('Remove', () => run(() => api.forgetInstruction(rule.id, snapshot.revision)));
      controls.push(forget); actions.append(forget);
    }
    form.append(text, actions, status);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!text.value.trim()) { status.textContent = 'Write an instruction first.'; return; }
      run(() => api.saveInstruction({ ...(rule ? { id: rule.id } : {}), text: text.value,
        scope: scope.value, expected_revision: snapshot.revision }));
    });
    return form;
  }

  function render(savedId = null) {
    drafts = new Map();
    for (const form of content.querySelectorAll('.instruction-editor[data-instruction-id]')) {
      const text = form.querySelector('textarea').value, scope = form.querySelector('select').value;
      if (form.dataset.instructionId !== savedId && (text !== form.baseline.text || scope !== form.baseline.scope)) {
        drafts.set(form.dataset.instructionId, { text, scope });
      }
    }
    content.replaceChildren();
    for (const [scope, title] of SCOPES) {
      const rows = snapshot.rules.filter(r => r.scope === scope);
      if (rows.length) content.append(section(title, ...rows.map(editor)));
    }
    content.append(section('Add an instruction', editor()));
    const local = section('Current conversation');
    local.append(el('p', 'rules-empty', 'Instructions for this conversation only.'));
    content.append(local);
    const mine = version;
    api.conversationState().then(result => {
      if (!active() || mine !== version) return;
      for (const rule of result?.rules || []) {
        const form = el('form', 'instruction-editor');
        const text = el('textarea'); text.value = rule.text; text.rows = 2; text.setAttribute('aria-label', 'Conversation instruction');
        const status = el('small'); status.setAttribute('role', 'status');
        const save = el('button', null, 'Save instruction'); save.type = 'submit';
        const mutate = async action => {
          if (!active() || mine !== version) return;
          save.disabled = forget.disabled = true;
          try { await action(); if (active() && mine === version) load(); }
          catch (error) { if (active() && mine === version) status.textContent = plainError(error); }
          finally { save.disabled = forget.disabled = false; }
        };
        const forget = button('Remove', () => mutate(() => api.forgetRule(rule.id)));
        form.append(text, save, forget, status);
        form.addEventListener('submit', e => { e.preventDefault(); mutate(() => api.updateRule(rule.id, text.value)); });
        local.append(form);
      }
    }).catch(error => { if (active() && mine === version) local.append(el('p', null, 'Conversation instructions unavailable: ' + plainError(error))); });
  }

  async function load() {
    const mine = ++version; locked = false; reload.hidden = true; content.replaceChildren(); notice.textContent = 'Loading…';
    try {
      const result = await api.instructions();
      if (disposed || mine !== version) return;
      snapshot = result; render(); notice.textContent = '';
    } catch (error) { if (!disposed && mine === version) notice.textContent = plainError(error); }
  }
  const off = api.onEvent?.(event => {
    if (event.type !== 'reset') return;
    version++; locked = true;
    content.querySelectorAll('input, textarea, select, button').forEach(c => { c.disabled = true; });
    notice.textContent = 'The assistant or vault changed. Reload before editing.'; reload.hidden = false;
  });
  page.cleanup = () => { disposed = true; version++; off?.(); };
  load();
  return page;
}
