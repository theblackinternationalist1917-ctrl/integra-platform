import { plainError as plain } from './dom.js';
// Create a solo vault or a network workspace. All invite admission lives in Networks.
const $ = (id) => document.getElementById(id);

export function shareSteps(api, { go, enter, busy }) {
  const mode = () => document.querySelector('#create-form input[name="mode"]:checked')?.value || 'solo';
  const createStatus = $('create-status');
  let open = false;

  const fillAlias = async () => {
    const alias = await api.alias().catch(() => '');
    for (const input of [$('create-alias'), $('auto-alias')]) if (input && !input.value) input.value = alias;
  };

  function showCreate() {
    open = true;
    createStatus.textContent = '';
    go('create');
    fillAlias();
    document.querySelector('#create-form input[name="mode"]:checked')?.focus();
  }

  const back = () => { open = false; go('home'); };

  for (const radio of document.querySelectorAll('#create-form input[name="mode"]')) {
    radio.addEventListener('change', () => {
      const shared = mode() === 'shared';
      $('create-name-row').hidden = !shared;
      $('create-note').hidden = !shared;
      if (shared) $('create-alias').focus();
    });
  }

  $('create-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy()) return;
    const shared = mode() === 'shared';
    const alias = $('create-alias').value.trim();
    if (shared && !alias) { createStatus.textContent = 'Choose a name others will see.'; $('create-alias').focus(); return; }
    createStatus.textContent = shared ? 'Making the vault and its keys…' : '';
    const result = await api.create(mode(), alias).catch((e) => ({ error: plain(e) }));
    if (!result) { createStatus.textContent = ''; return; }
    if (result.error) { createStatus.textContent = result.error; return; }
    enter(result.root);
  });

  $('create-back').addEventListener('click', back);
  window.addEventListener('keydown', (event) => { if (open && event.key === 'Escape') back(); });

  return { showCreate, isOpen: () => open };
}
