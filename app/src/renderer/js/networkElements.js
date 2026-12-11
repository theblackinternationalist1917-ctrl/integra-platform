import { el, plainError } from './dom.js';
export { el };
export function button(text, run, className = '') {
  const node = el('button', className, text); node.type = 'button';
  node.addEventListener('click', run); return node;
}
export function field(label, { value = '', multiline = false, max = 160, placeholder = '', type = 'text' } = {}) {
  const wrapper = el('label', 'net-field'), input = el(multiline ? 'textarea' : 'input');
  input.value = value; input.maxLength = max; input.placeholder = placeholder;
  if (!multiline) input.type = type;
  wrapper.append(el('span', null, label), input);
  return { wrapper, input };
}
export function dialog(title, description = '') {
  const node = el('dialog', 'net-dialog'), form = el('form');
  const body = el('div', 'net-form-body'), error = el('p', 'net-error'); error.setAttribute('role', 'alert');
  form.append(el('h2', null, title));
  if (description) form.append(el('p', 'net-hint', description));
  form.append(body, error);
  const actions = el('div', 'net-form-actions'), cancel = button('Cancel', () => node.close());
  const submit = el('button', 'net-primary', 'Save'); submit.type = 'submit'; actions.append(cancel, submit);
  form.append(actions); node.append(form); document.body.append(node);
  node.addEventListener('close', () => node.remove(), { once: true });
  node.showModal();
  return { node, form, body, error, submit, async run(work) {
    submit.disabled = true; cancel.disabled = true; error.textContent = '';
    try { await work(); node.close(); } catch (e) { error.textContent = plainError(e); }
    finally { submit.disabled = false; cancel.disabled = false; }
  } };
}

/** A document occupies the network's content column, never a modal over another editor. */
export function editorWorkspace(host, title, description = '', restore = () => {}) {
  if (host.querySelector('.net-editor-workspace')) throw new Error('Finish the open document first');
  const node = el('section', 'net-editor-workspace net-document-dialog'), form = el('form');
  node.setAttribute('aria-label', title);
  const body = el('div', 'net-form-body'), error = el('p', 'net-error'); error.setAttribute('role', 'alert');
  const head = el('header', 'net-workspace-head'), back = button('‹ Back', () => node.requestClose());
  head.append(back, el('span', null, description || title));
  const submit = el('button', 'net-primary', 'Save'); submit.type = 'submit'; head.append(submit);
  const root = host.closest('.networks,.network-compact');
  const navigate = event => {
    if (node.contains(event.target) || !event.target.closest('button,a,input,select')) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const target = event.target.closest('button,a,input,select'), type = event.type;
    node.requestClose();
    Promise.resolve(node.saving).then(() => {
      if (node.isConnected) return;
      if (type === 'click') target.click(); else target.dispatchEvent(new Event(type, { bubbles: true }));
    }).catch(() => {});
  };
  for (const type of ['click','change','input']) root?.addEventListener(type, navigate, true);
  const close = () => {
    for (const type of ['click','change','input']) root?.removeEventListener(type, navigate, true);
    node.dispatchEvent(new Event('close')); node.remove(); host.classList.remove('is-network-editing'); restore();
  };
  node.close = close; node.requestClose = close;
  form.append(head, body, error); node.append(form); host.classList.add('is-network-editing'); host.append(node);
  return { node, form, body, error, submit, async run(work) {
    submit.disabled = back.disabled = true; error.textContent = '';
    node.saving = Promise.resolve().then(work);
    try { await node.saving; close(); } catch (e) { error.textContent = plainError(e); }
    finally { submit.disabled = back.disabled = false; }
  } };
}
