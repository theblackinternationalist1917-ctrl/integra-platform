/* Explicit facts: note-derived evidence stays in its vault and expires with its revision. */
import { el, button, section, choose, plainError } from './settingRows.js';
import { noteChoices } from './noteChoices.js';

export function memoryPage(api, vault) {
  const page = el('div', 'instructions-page'), content = el('div'), notice = el('p');
  notice.setAttribute('role', 'status');
  let snapshot, version = 0, disposed = false, locked = false;
  const drafts = new Map();
  page.append(el('p', null, 'Facts are stored privately on this device. Facts with changed or missing sources are excluded from answers. Manage instructions under Provider and instructions.'),
    button('Reload memory', load), notice, content);
  const active = mine => !disposed && !locked && mine === version;
  function editor(fact = null) {
    const id = fact?.id || 'new', draft = drafts.get(id);
    const form = el('form', 'instruction-editor'); form.dataset.memoryId = id;
    const text = el('textarea'); text.rows = 3; text.maxLength = 2000; text.value = draft?.text ?? fact?.text ?? '';
    text.setAttribute('aria-label', 'Remembered fact');
    const scope = choose([['vault', 'This vault'], ['app', 'All vaults']], draft?.scope ?? fact?.scope ?? 'vault', () => {});
    scope.setAttribute('aria-label', 'Fact scope');
    const path = noteChoices(vault, [draft?.path ?? fact?.source?.path ?? ''], { label: 'Source note' });
    const quote = el('textarea'); quote.rows = 2; quote.maxLength = 2000; quote.value = draft?.quote ?? fact?.source?.quote ?? '';
    quote.placeholder = 'Exact source excerpt'; quote.setAttribute('aria-label', 'Source excerpt');
    const status = el('small'); status.setAttribute('role', 'status');
    const fields = el('fieldset');
    if (fact) form.append(el('strong', null, ({ personal: 'Personal fact', current: 'Source unchanged', stale: 'Source changed — excluded from answers', missing: 'Source unavailable — excluded from answers' })[fact.status]));
    if (fact?.source) form.append(el('small', null, `${fact.source.path} · revision ${fact.source.revision.slice(0, 12)}`));
    const save = el('button', 'settings-save', fact ? 'Save changes' : 'Add fact'); save.type = 'submit';
    const controls = [text, scope, ...path.element.querySelectorAll('input,select,button'), quote, save], mine = version;
    const rememberDraft = () => drafts.set(id, { text: text.value, scope: scope.value, path: path.value()[0] || '', quote: quote.value });
    for (const control of controls) control.addEventListener('input', rememberDraft);
    path.element.addEventListener('input', rememberDraft);
    async function mutate(action) {
      if (!active(mine)) return;
      fields.disabled = true;
      try {
        const next = await action();
        if (!active(mine)) return;
        drafts.delete(id); snapshot = next; render(); notice.textContent = 'Saved';
      } catch (e) { if (active(mine)) status.textContent = plainError(e) + ' Your draft is kept.'; }
      finally { if (active(mine)) fields.disabled = false; }
    }
    const evidence = el('details'); evidence.open = !!fact?.source && fact.status !== 'current';
    evidence.append(el('summary', null, 'Source evidence (optional)'), path.element, quote);
    const sync = () => { evidence.hidden = scope.value === 'app'; }; scope.addEventListener('change', sync); sync();
    const actions = el('div', 'instruction-actions'); actions.append(scope, save);
    fields.append(text, evidence, actions); form.append(fields);
    if (fact) { const forget = button('Remove', () => mutate(() => api.forgetMemory(fact.id, snapshot.revision))); controls.push(forget); actions.append(forget); }
    form.append(status);
    form.addEventListener('submit', e => {
      e.preventDefault();
      mutate(() => api.saveMemory({ id: fact?.id, text: text.value, scope: scope.value,
        path: scope.value === 'app' ? '' : path.value()[0] || '', quote: quote.value, expected_revision: snapshot.revision }));
    });
    return form;
  }
  function render() {
    content.replaceChildren(section('Saved facts', ...(snapshot.facts.length ? snapshot.facts.map(editor) : [el('p', null, 'No saved facts.')])), section('Add a fact', editor()));
  }
  async function load() {
    const mine = ++version; locked = false; content.replaceChildren(); notice.textContent = 'Loading…';
    try { const result = await api.memory(); if (active(mine)) { snapshot = result; render(); notice.textContent = ''; } }
    catch (e) { if (active(mine)) notice.textContent = plainError(e); }
  }
  const off = api.onEvent?.(event => {
    if (event.type !== 'reset') return;
    version++; locked = true; drafts.clear();
    content.querySelectorAll('fieldset,input,textarea,select,button').forEach(c => { c.disabled = true; });
    notice.textContent = 'The vault or assistant changed. Reload memory before editing.';
  });
  page.cleanup = () => { disposed = true; version++; off?.(); };
  load(); return page;
}
