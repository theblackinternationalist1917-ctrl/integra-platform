/*
 * Auto's build page: the vault being built, shown in the launch window.
 *
 * The main process makes the folder and runs the assistant with no vault window open
 * (vaultBuilder.js); this page shows its progress — what the assistant is doing, then each
 * file as it is drafted and as it is written. The vault window opens only when the build is
 * done. A build that ends with nothing written removes its folder, and this page says so and
 * offers the way back to the prompt.
 */

import { plainError } from './assistantSettings.js';

const $ = (id) => document.getElementById(id);

/**
 * @param {object} api the launcher bridge
 * @param {{go: (view: string) => void, onBack: () => void, onSettings: () => void}} nav
 */
export function buildPage(api, { go, onBack, onSettings }) {
  const page = $('build-page');
  const files = $('build-files');
  const phase = $('build-phase');
  const status = $('build-status');
  const stop = $('build-stop');
  const back = $('build-back');
  // After a failure, quietly offered beside Back: most failures are a key or a model.
  const settings = $('build-settings');
  const rows = new Map();

  function row(path) {
    if (!rows.has(path)) {
      const item = document.createElement('li');
      item.className = 'build-file';
      item.textContent = path;
      files.append(item);
      rows.set(path, item);
      item.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    return rows.get(path);
  }

  api.onProgress((update) => {
    if (update.type === 'phase') phase.textContent = update.text;
    if (update.type === 'drafted') row(update.path);
    if (update.type === 'created') row(update.path).classList.add('is-created');
    if (update.type === 'failed') {
      const item = row(update.path);
      item.classList.add('is-failed');
      const why = document.createElement('small');
      why.textContent = 'not written';
      why.title = update.text || '';
      item.append(why);
    }
  });

  stop.addEventListener('click', async () => {
    stop.disabled = true;
    phase.textContent = 'Stopping';
    await api.stop().catch(() => {});
  });
  back.addEventListener('click', onBack);
  settings.addEventListener('click', onSettings);

  /**
   * Build and, when it succeeds, hand off to the vault window.
   * @returns {Promise<{ok: boolean, error?: string}>} the failure, for a name the setup page must fix
   */
  async function run(name, place, purpose, summary, shared = null) {
    rows.clear();
    files.replaceChildren();
    page.classList.remove('build-page-done');
    phase.textContent = 'Creating the folder';
    status.textContent = '';
    stop.hidden = false;
    stop.disabled = false;
    back.hidden = true;
    settings.hidden = true;
    $('build-title').textContent = `Building ${name}`;
    $('build-summary').textContent = summary;
    go('build');

    const result = await api.build(name, place, purpose, shared).catch((e) => ({ ok: false, error: plainError(e) }));
    page.classList.add('build-page-done');
    stop.hidden = true;
    if (result.ok) {
      $('build-title').textContent = `Built ${name}`;
      document.body.classList.add('is-leaving');
      return result;
    }
    $('build-title').textContent = `${name} was not built`;
    phase.textContent = result.removed ? 'Nothing was written, so the new folder was removed.' : 'The build did not finish.';
    status.textContent = result.error;
    back.hidden = false;
    settings.hidden = false;
    back.focus();
    return result;
  }

  return { run, isRunning: () => !stop.hidden };
}
