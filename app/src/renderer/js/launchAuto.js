/*
 * Auto: three more pages of the launch window.
 *
 *   setup    provider settings: the same fields and keys as the Settings window (the form is
 *            shared, not copied). Shown first only when no provider was set up before;
 *            otherwise one quiet link away. Continue saves them.
 *   prompt   the vault's name and place, and a prompt window: say what it is for, and Build.
 *   build    the assistant building it, file by file (launchBuild.js).
 *
 * Nothing is created before Build, and the vault window opens only once the build is done.
 * Settings are saved at Continue, so a failure there — a refused endpoint, a malformed key —
 * is met on the page that can fix it.
 */

import { settingsForm, plainError } from './assistantSettings.js';
import { buildPage } from './launchBuild.js';
import { HERE } from './platform.js';

const $ = (id) => document.getElementById(id);
const PAGES = ['home', 'setup', 'prompt', 'build', 'create', 'convert', 'keys', 'networks'];
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/;

/** Starting points for the prompt, each a sentence to edit rather than a template to fill. */
const IDEAS = [
  ['Research log', 'A research log for a project: sources with short summaries, methods, open questions, and a weekly journal.'],
  ['Course notes', 'Notes for a course: one note per lecture, a glossary of key terms, and a revision checklist.'],
  ['Reading group', 'A reading group: a note per session with the assigned reading, discussion questions, and a running list of themes.'],
  ['Project wiki', 'A small project wiki: overview, decisions made and why, people and roles, and a task list.'],
];

/** Show one page. Pages before it lift away, pages after it wait below. */
export function go(view) {
  const at = PAGES.indexOf(view);
  document.body.dataset.view = view;
  document.querySelectorAll('.launch-layer').forEach((layer, i) => {
    layer.classList.toggle('is-after', i < at);
    layer.classList.toggle('is-current', i === at);
    layer.inert = i !== at;
  });
}

/**
 * @param {object} api the launcher bridge
 * @param {{path: string, where: string}} place the default location, Documents
 * @param {{model: string, host: string, apple?: boolean}|null} saved a provider set up in an earlier session;
 *   `apple`: Apple Intelligence is on for Auto (named instead, once it says it is ready).
 *   With one, Auto opens on the prompt; without, on provider settings first.
 */
export function autoStep(api, place, saved) {
  const name = $('auto-name');
  const purpose = $('auto-purpose');
  const setupStatus = $('setup-status');
  const promptStatus = $('prompt-status');
  let fields = null;
  let loading = null;
  let busy = false;
  /** Where provider settings return to when left without saving: the page they were opened from. */
  let returnTo = 'home';
  const building = buildPage(api, {
    go,
    onBack: () => { go('prompt'); focusSoon(purpose); },
    onSettings: () => openSettings('prompt'),
  });

  const setPlace = (chosen) => {
    place = chosen;
    $('auto-where').textContent = chosen.where;
    $('auto-where').title = chosen.path;
  };
  setPlace(place);
  const setProvider = (summary) => {
    saved = summary;
    $('prompt-provider').textContent = summary ? [summary.model, summary.host].filter(Boolean).join(' · ') : '';
  };
  setProvider(saved);
  // Apple Intelligence on for Auto, and ready: it builds, so it is what the prompt page names.
  if (saved?.apple && api.apple) {
    api.apple().then((s) => { if (s?.available) setProvider({ model: 'Apple Intelligence', host: HERE }); }).catch(() => {});
  }

  /** The assistant's fields, fetched once, the first time provider settings are shown. */
  function load() {
    loading ||= settingsForm({ settings: api.settings, credentials: api.credentials, verifier: api.verifier, apple: api.apple, models: api.models })
      .then((loaded) => { fields = loaded; document.querySelector('.auto-loading').replaceWith(loaded.element); })
      .catch((e) => { document.querySelector('.auto-loading').textContent = `The assistant settings could not load: ${plainError(e)}`; });
    return loading;
  }

  /** Move focus after the page has risen into place, so the caret never arrives first. */
  const focusSoon = (field, select = false) => setTimeout(() => { field.focus(); if (select) field.select(); }, 380);

  function openSettings(from) {
    returnTo = from;
    setupStatus.textContent = '';
    go('setup');
    load().then(() => setTimeout(() => (fields ? fields.focus() : $('setup-next').focus()), 380));
  }

  /** Auto: straight to the prompt when a provider is already set up, else set one up first. */
  function show() {
    if (saved) {
      go('prompt');
      focusSoon(purpose);
    } else {
      openSettings('home');
    }
  }

  function back() {
    if (busy) return;
    const view = document.body.dataset.view;
    setupStatus.textContent = '';
    promptStatus.textContent = '';
    if (view === 'build') return;   // the page's own Stop and Back decide
    const to = view === 'setup' ? returnTo : 'home';
    go(to);
    if (to === 'home') $('auto').focus({ preventScroll: true });
    else focusSoon(purpose);
  }

  /** Point at the field that needs attention, rather than only saying so. */
  function refuse(status, text, field) {
    status.textContent = text;
    if (!field) return;
    field.setAttribute('aria-invalid', 'true');
    field.addEventListener('input', () => { field.removeAttribute('aria-invalid'); status.textContent = ''; }, { once: true });
    field.focus();
  }

  function lock(on, page) {
    busy = on;
    page.querySelectorAll('button').forEach((button) => { button.disabled = on; });
  }

  // --- provider settings ---------------------------------------------------------------------

  $('setup-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    await load();
    if (!fields) return refuse(setupStatus, 'The assistant settings did not load, so there is nothing to build with.');
    // A model on this machine may need no key; anything else does, and local storage can
    // answer for it. When it cannot say (null), the engine will, on the first turn.
    // Apple Intelligence on this Mac, turned on for Auto, builds with no key at all.
    if (fields.providerKey() === false && !LOCAL.test(fields.endpoint()) && !fields.buildsAlone()) {
      return refuse(setupStatus, 'Add a provider key. The assistant cannot build without one.',
        document.querySelector('.launch-auto .key-row input'));
    }
    lock(true, $('setup-page'));
    setupStatus.textContent = 'Saving the assistant settings…';
    try {
      await fields.save();
    } catch (e) {
      lock(false, $('setup-page'));
      return refuse(setupStatus, plainError(e));
    }
    lock(false, $('setup-page'));
    setupStatus.textContent = '';
    let host = '';
    try { host = new URL(fields.endpoint()).host; } catch { /* shown without a host */ }
    setProvider(fields.buildsAlone() ? { model: 'Apple Intelligence', host: HERE }
      : fields.localModel() ? { model: fields.localModel(), host: HERE } : { model: fields.model() || 'default model', host });
    go('prompt');
    focusSoon(purpose);
  });

  // --- prompt ------------------------------------------------------------------------------

  for (const [label, text] of IDEAS) {
    const idea = document.createElement('button');
    idea.type = 'button';
    idea.textContent = label;
    idea.addEventListener('click', () => {
      purpose.value = text;
      purpose.dispatchEvent(new Event('input'));
      purpose.focus();
      purpose.setSelectionRange(text.length, text.length);
    });
    $('prompt-ideas').append(idea);
  }

  purpose.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      $('prompt-form').requestSubmit();
    }
  });

  $('auto-shared').addEventListener('change', (event) => { $('auto-alias').hidden = !event.target.checked; if (event.target.checked) $('auto-alias').focus(); });
  $('prompt-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    const vault = name.value.trim();
    if (!vault) return refuse(promptStatus, 'Give the vault a name.', name);
    if (/[/:\\]/.test(vault) || vault.startsWith('.')) {
      return refuse(promptStatus, 'A vault name cannot contain slashes or colons, or start with a dot.', name);
    }
    if (!purpose.value.trim()) return refuse(promptStatus, 'Say what the vault is for. The assistant builds from this.', purpose);
    const shared = $('auto-shared').checked ? { alias: $('auto-alias').value.trim() } : null;
    if (shared && !shared.alias) return refuse(promptStatus, 'Choose a name others will see.', $('auto-alias'));
    busy = true;
    promptStatus.textContent = '';
    const summary = [vault, place.where, saved?.model].filter(Boolean).join(' · ');
    const result = await building.run(vault, place.path, purpose.value, summary, shared);
    busy = false;
    // A name that is taken is fixed here, on the prompt page, so come back and point at it.
    if (!result.ok && !result.removed && /already exists/i.test(result.error)) {
      go('prompt');
      refuse(promptStatus, result.error, name);
    }
  });

  // --- all pages ---------------------------------------------------------------------------

  $('setup-back').addEventListener('click', back);
  $('prompt-back').addEventListener('click', back);
  $('prompt-settings').addEventListener('click', () => openSettings('prompt'));
  $('auto-place').addEventListener('click', async () => {
    const chosen = await api.place().catch((e) => { promptStatus.textContent = plainError(e); return null; });
    if (chosen) setPlace(chosen);
  });
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && document.body.dataset.view !== 'home') back();
  });

  return { show, isOpen: () => document.body.dataset.view !== 'home' };
}
