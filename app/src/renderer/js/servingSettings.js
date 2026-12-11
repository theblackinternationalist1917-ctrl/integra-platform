import { el, plainError } from './dom.js';

export async function servingPage(api, vaultAI) {
  const page = el('div');
  const heading = el('h4', null, 'Background sync');
  const label = el('label');
  const input = document.createElement('input');
  input.type = 'checkbox';
  label.append(input, document.createTextNode(' Sync with windows closed'));

  const detail = el(
    'p',
    null,
    'Sync with members while this device is awake and online. Quit Integra to stop syncing. Vaults remain on your devices.',
  );
  const error = el('p');
  error.setAttribute('role', 'status');

  const state = await api.status();
  input.checked = state.enabled;
  input.disabled = !state.available;
  if (!state.available) error.textContent = 'Keep an Integra window open to sync on this computer.';

  input.onchange = async () => {
    input.disabled = true;
    try {
      const next = await api.configure(input.checked);
      input.checked = next.enabled;
      error.textContent = '';
    } catch (e) {
      input.checked = !input.checked;
      error.textContent = plainError(e);
    } finally {
      input.disabled = false;
    }
  };
  page.append(heading, label, detail, error);

  if (vaultAI) {
    try {
      const ai = await vaultAI.status();
      const aiHeading = el('h4', null, 'Vault AI');
      const aiLabel = el('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = ai.hosting;
      check.disabled = !ai.canHost;
      aiLabel.append(check, document.createTextNode(' Share model with this vault'));
      const hint = el(
        'p',
        null,
        'Members can use this model while the device is awake. Credentials and private chats remain on this device. Usage counts toward your account limits.',
      );
      check.onchange = async () => {
        check.disabled = true;
        try {
          await vaultAI.configure(ai.id, check.checked);
        } catch (e) {
          check.checked = !check.checked;
          error.textContent = plainError(e);
        } finally {
          check.disabled = false;
        }
      };
      page.append(aiHeading, aiLabel, hint);
    } catch { /* Vault AI unavailable for this vault */ }
  }
  return page;
}
