/*
 * Modal dialog for querying a shared vault's AI models hosted on connected members' devices.
 */
import { el, plainError } from './dom.js';

export async function openVaultAI(api, id) {
  const state = await api.status(id);
  const dialog = el('dialog', 'dialog');
  const head = el('h3', '', 'Vault AI');
  const close = el('button', '', 'Close');
  const models = el('select');
  const note = el('p');
  const answers = el('div');
  const form = el('form');
  const input = el('textarea');
  const send = el('button', '', 'Send');

  close.type = 'button';
  close.onclick = () => dialog.close();
  input.required = true;
  input.rows = 3;
  input.maxLength = 12000;
  input.setAttribute('aria-label', 'Question for vault AI');
  send.type = 'submit';
  models.setAttribute('aria-label', 'Available member models');

  for (const model of state.models || []) {
    const option = el('option', '', `${model.name} · ${model.provider}`);
    option.value = model.host;
    models.append(option);
  }
  note.textContent = state.available
    ? 'Questions go to the selected model through its owner’s device. Keys and private conversations stay private.'
    : 'Vault AI is offline. A member with a model needs to open Integra.';
  send.disabled = !state.available;

  let history = [];
  let alive = true;
  form.append(input, send);
  dialog.append(head, close, models, note, answers, form);
  document.body.append(dialog);
  dialog.addEventListener('close', () => {
    alive = false;
    dialog.remove();
  }, { once: true });
  dialog.showModal();
  input.focus();

  form.onsubmit = async (e) => {
    e.preventDefault();
    const message = input.value.trim();
    if (!message) return;
    send.disabled = true;
    try {
      const modelRevision = (state.models || []).find((m) => m.host === models.value)?.revision;
      const result = await api.request(
        id,
        'ask',
        { message, history, host: models.value, modelRevision },
        state.context,
      );
      if (!alive) return;
      answers.append(el('p', '', message), el('p', '', result.text));
      history = [...history, { role: 'user', content: message }, { role: 'assistant', content: result.text }].slice(-12);
      input.value = '';
    } catch (error) {
      if (alive) note.textContent = plainError(error);
    } finally {
      if (alive) send.disabled = false;
    }
  };
}
