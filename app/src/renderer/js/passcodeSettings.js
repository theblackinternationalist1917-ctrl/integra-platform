/*
 * Settings → Passcode: set, change or remove the passcode asked at launch. The keys themselves stay in the main
 * process (window.integra.keys returns status only); a wrong current passcode comes back as an error whose text says so. Changing it re-wraps one entry, so it is instant and every vault keeps opening.
 */
import { el, section, row, button, plainError } from './settingRows.js';
import { recoveryRows } from './recoverySettings.js';

const AUTO = [['off', 'Never'], ['sleep', 'On sleep'], ['5', 'After 5 minutes'], ['15', 'After 15 minutes'], ['60', 'After 1 hour']];

const field = (label, autocomplete) => {
  const input = el('input');
  Object.assign(input, { type: 'password', autocomplete, spellcheck: false });
  input.setAttribute('aria-label', label);
  return input;
};

export async function passcodePage(keys) {
  const page = el('div', 'passcode-settings');
  const note = el('small', 'setting-note'); note.setAttribute('role', 'status');
  const actions = el('div', 'setting-actions');
  const form = el('div'); form.hidden = true;
  let status = await keys.status();

  const current = field('Current passcode', 'current-password');
  const next = field('New passcode', 'new-password');
  const again = field('Confirm passcode', 'new-password');
  const hint = el('small', 'setting-note');
  next.addEventListener('input', () => { hint.textContent = next.value && next.value.length < 6 ? 'At least 6 characters recommended' : ''; });
  const state = el('span', null);

  const say = (message) => { note.textContent = message || ''; };
  const clear = () => { current.value = next.value = again.value = ''; hint.textContent = ''; };

  const apply = async (passcode) => {
    try {
      status = await keys.setPasscode({ passcode, current: current.value });
      form.hidden = true; clear();
      say(passcode ? 'Passcode saved' : 'Passcode removed');
    } catch (error) { say(plainError(error)); }
    draw();
  };

  const open = (removing) => {
    clear(); say('');
    for (const node of [next, again]) node.closest('label').hidden = removing;
    hint.hidden = removing;
    for (const node of form.querySelectorAll('.is-current')) node.hidden = !status.hasPasscode;
    save.textContent = removing ? 'Remove passcode' : 'Save';
    save.onclick = removing ? () => apply('') : () => {
      if (!next.value) { say('Enter a passcode or select Remove.'); return; }
      if (next.value !== again.value) { say('Passcodes do not match.'); return; }
      return apply(next.value);
    };
    form.hidden = false;
    (status.hasPasscode ? current : next).focus();
  };

  const save = button('Save', () => {});
  const cancel = button('Cancel', () => { form.hidden = true; clear(); say(''); });
  const currentRow = row('Current passcode', null, current);
  currentRow.classList.add('is-current');
  const buttons = el('div', 'setting-actions');
  buttons.append(save, cancel);
  form.append(currentRow, row('New passcode', null, next), row('Confirm passcode', null, again), hint, buttons);

  function draw() {
    state.textContent = !status.initialised ? 'Not set up' : status.hasPasscode ? 'On' : 'Off';
    actions.replaceChildren();
    if (status.initialised) {
      actions.append(button(status.hasPasscode ? 'Change…' : 'Set…', () => open(false)));
      if (status.hasPasscode) actions.append(button('Remove…', () => open(true)));
    }
  }
  draw();
  const auto = el('select');
  for (const [value, label] of AUTO) auto.append(Object.assign(el('option', null, label), { value }));
  keys.autoLock().then(({ mode }) => { auto.value = mode; }).catch(() => {});
  auto.addEventListener('change', () => keys.autoLock(auto.value).catch((error) => say(plainError(error))));
  const lockNow = button('Lock now', () => keys.lock().catch((error) => say(plainError(error))));
  page.append(section(null, row('Passcode', 'Required when Integra opens', state), row('Lock automatically', /Mac/.test(navigator.platform) ? 'Or press ⌃⌘L' : 'Or press Ctrl+Alt+L', auto)), actions, form, note);
  if (status.initialised) page.append(...recoveryRows(keys, () => status));
  if (status.initialised) { const lockRow = el('div', 'setting-actions'); lockRow.append(lockNow); page.append(lockRow); }
  return page;
}
