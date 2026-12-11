import { el, plainError } from './dom.js';
import { button, field } from './networkElements.js';

export function installedModules(api) {
  const node = el('section', 'platform-commons-preview platform-installed-modules');
  const heading = el('h2', null, 'Installed modules');
  const content = el('div');
  const status = el('p');
  status.setAttribute('role', 'status');
  node.setAttribute('aria-label', 'Installed modules');
  node.append(heading, content, status);
  let generation = 0;

  function close() {
    generation++;
    content.replaceChildren();
    status.textContent = '';
  }

  async function refresh(focusId) {
    close();
    const request = generation;
    try {
      const modules = await api.list();
      if (generation !== request) return;
      if (!modules.length) {
        content.append(el('p', null, 'No modules installed.'));
        return;
      }
      for (const module of modules) {
        const name = module.name || module.id;
        const entry = el('article', 'platform-commons-entry');
        const open = button(name, () => showModule(module));
        const toggle = button(module.enabled ? 'Disable' : 'Enable', () => run(toggle, async () => {
          open.disabled = true;
          try {
            await api.setEnabled(module.id, !module.enabled);
            if (generation === request) await refresh(module.id);
          } finally { open.disabled = !module.enabled; }
        }));
        open.disabled = !module.enabled;
        toggle.disabled = module.revoked;
        toggle.setAttribute('aria-label', `${toggle.textContent} ${name}`);
        entry.append(open, el('span', null, module.revoked ? ' · Revoked · ' : module.enabled ? ' · Enabled · ' : ' · Disabled · '), toggle);
        content.append(entry);
        if (focusId === module.id) toggle.focus();
      }
    } catch (error) {
      if (generation === request) status.textContent = plainError(error);
    }
  }

  async function run(control, work) {
    const request = generation;
    control.disabled = true;
    status.textContent = '';
    try { await work(); }
    catch (error) { if (generation === request) status.textContent = plainError(error); }
    finally { control.disabled = false; }
  }

  function form(action) {
    const element = el('form', 'net-form-body');
    element.setAttribute('aria-label', action);
    const submit = el('button', null, action);
    submit.type = 'submit';
    return { element, submit };
  }

  function showModule({ id, name, fields }) {
    close();
    const request = generation;
    const back = button('Back to installed modules', () => refresh(id));
    const title = el('h3', null, name || id);
    const create = form('Create record');
    const read = form('Read record');
    const lookup = field('Record ID', { max: 36 });
    lookup.input.required = true;
    const inputs = fields.map(key => {
      const entry = field(key, { multiline: true, max: 8192 });
      create.element.append(entry.wrapper);
      return [key, entry.input];
    });
    const receipt = el('div');
    const result = el('dl');
    create.element.append(create.submit, receipt);
    read.element.append(lookup.wrapper, read.submit, result);
    lookup.input.addEventListener('input', () => result.replaceChildren());
    create.element.addEventListener('submit', event => {
      event.preventDefault();
      run(create.submit, async () => {
        const values = Object.fromEntries(inputs.map(([key, input]) => [key, input.value]));
        const record = await api.create(id, values);
        if (generation !== request) return;
        lookup.input.value = record.recordId;
        result.replaceChildren();
        const copy = button('Copy link', () => run(copy, async () => {
          await navigator.clipboard.writeText(record.link);
          if (generation === request) status.textContent = 'Link copied.';
        }));
        receipt.replaceChildren(el('p', null, record.link), copy);
        status.textContent = 'Record created.';
      });
    });
    read.element.addEventListener('submit', event => {
      event.preventDefault();
      run(read.submit, async () => {
        result.replaceChildren();
        const recordId = lookup.input.value.trim();
        const data = await api.read(id, recordId);
        if (generation !== request || lookup.input.value.trim() !== recordId) return;
        status.textContent = data ? 'Record loaded.' : 'Record not found.';
        if (data) for (const key of fields) result.append(el('dt', null, key), el('dd', null, data[key]));
      });
    });
    content.append(back, title, create.element, read.element);
    back.focus();
  }

  return { node, refresh, close };
}
