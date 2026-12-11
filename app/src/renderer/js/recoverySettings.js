/*
 * Settings → Passcode → Recovery key: make a new recovery key. Every encrypted vault on this computer gets it, and the
 * old key stops working, so the key is shown once and one group is typed back before the page lets it go (as at setup).
 * The key text arrives here once and is dropped when the person is done; nothing else about the keys crosses.
 */
import { el, row, button, plainError } from './settingRows.js';

export function recoveryRows(keys, getStatus) {
  const form = el('div'); form.hidden = true;
  const note = el('small', 'setting-note'); note.setAttribute('role', 'status');
  const current = Object.assign(el('input'), { type: 'password', autocomplete: 'current-password', spellcheck: false });
  current.setAttribute('aria-label', 'Current passcode');
  const shown = el('div'); shown.hidden = true;
  const key = el('p', 'recovery-key');
  const quiz = Object.assign(el('input'), { type: 'text', autocomplete: 'off', spellcheck: false, size: 6 });
  let text = '', asked = 0;
  const say = (message) => { note.textContent = message || ''; };
  const close = () => { text = ''; key.replaceChildren(); quiz.value = current.value = ''; shown.hidden = true; form.hidden = true; };

  const make = button('Make key', async () => {
    try {
      const out = await keys.regenerateRecovery({ current: current.value });
      text = out.recoveryKey; current.value = '';
      const groups = text.split('-');
      asked = Math.floor(Math.random() * groups.length);
      key.replaceChildren(...groups.map((g, i) => Object.assign(el('span', i === asked ? 'is-asked' : null, g), {})));
      quiz.setAttribute('aria-label', `Type group ${asked + 1}`); quiz.placeholder = `Group ${asked + 1}`;
      shown.hidden = false; makeRow.hidden = true;
      say(out.left?.length ? `Not changed in: ${out.left.join(', ')}. The old key still opens those.` : '');
    } catch (error) { say(plainError(error)); }
  });
  const makeRow = el('div', 'setting-actions'); makeRow.append(make);
  const copy = button('Copy', () => navigator.clipboard?.writeText(text).then(() => say('Copied')).catch(() => say('Could not copy')));
  const done = button('Done', () => {
    if (quiz.value.trim().toUpperCase() !== text.split('-')[asked]) { say('That is not the group. Check the key and try again.'); return; }
    close(); makeRow.hidden = false; say('New recovery key in use');
  });
  const buttons = el('div', 'setting-actions'); buttons.append(copy, done);
  shown.append(key, quiz, buttons);
  const cancel = button('Cancel', () => { close(); makeRow.hidden = false; say(''); });
  const start = button('New key…', () => {
    say(''); current.value = ''; form.hidden = false; makeRow.hidden = false;
    for (const node of form.querySelectorAll('.is-current')) node.hidden = !getStatus().hasPasscode;
    (getStatus().hasPasscode ? current : make).focus();
  });
  const currentRow = row('Current passcode', null, current); currentRow.classList.add('is-current');
  makeRow.append(cancel);
  form.append(currentRow, makeRow, shown);
  const head = row('Recovery key', 'Replaces the old one in every encrypted vault', start);
  return [head, form, note];
}
