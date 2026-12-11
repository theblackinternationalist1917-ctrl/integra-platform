/*
 * The launch window's page: list the vaults, choose one, hand off.
 *
 * The rows are built before the entrance starts and everything begins invisible, so the
 * first thing on screen is black and the mark is the first thing to arrive. Choosing a
 * vault plays the exit while the main process opens it; if that fails, the page comes back
 * and says why.
 *
 * Open takes an existing folder and Create makes an empty one. Auto continues in this same
 * window (launchAuto.js): a setup page for the vault and the assistant, then a prompt page
 * for what to build. Nothing is created or opened until the prompt is sent.
 */

import { networkSteps } from './launchNetworks.js';
import { autoStep, go } from './launchAuto.js';
import { shareSteps } from './launchShare.js';
import { keysStep } from './launchKeys.js';
import { convertStep } from './launchConvert.js';

// The mark chosen in Settings → Appearance, cached by the main window.
try { if (localStorage.getItem('integra:logo') === 'emblem') document.documentElement.dataset.logo = 'emblem'; } catch { /* default mark */ }

const api = window.launcher;
const $ = (id) => document.getElementById(id);
const list = $('vaults');
const note = $('note');
let busy = false;
let auto = null;

// The same preference the main window keeps, read the same way: the OS setting can only
// ever turn motion down.
try {
  const motion = localStorage.getItem('integra:motion');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.documentElement.dataset.motion = motion === 'off' ? 'off' : reduced ? 'reduced' : motion || 'full';
} catch { /* no storage: full motion */ }

function say(text) {
  note.textContent = text || '';
}

function span(className, text) {
  const node = document.createElement('span');
  node.className = className;
  node.textContent = text;
  return node;
}

function row(vault, i) {
  const button = document.createElement('button');
  button.className = 'launch-row';
  button.title = vault.root;
  button.style.setProperty('--i', i);
  button.append(span('launch-name', vault.name));
  if (!vault.exists) button.append(span('launch-tag is-missing', 'MISSING'));
  else if (vault.last) button.append(span('launch-tag', 'LAST'));
  button.append(span('launch-where', vault.where));
  if (!vault.exists) button.setAttribute('aria-disabled', 'true');
  button.addEventListener('click', () =>
    (vault.exists ? convert(vault.root) : say(`${vault.name} is no longer at ${vault.where}.`)));
  const item = document.createElement('li');
  item.append(button);
  item.className = vault.exists ? 'launch-removable' : 'launch-removable launch-missing';
  const dismiss = document.createElement('button');
  dismiss.className = 'launch-dismiss';
  dismiss.textContent = '×';
  dismiss.title = 'Remove from this list (the folder is kept)';
  dismiss.setAttribute('aria-label', `Remove ${vault.name} from the list`);
  dismiss.addEventListener('click', async () => {
    if (busy || dismiss.disabled) return;
    dismiss.disabled = true;
    try {
      await api.forget(vault.root);
      const next = item.nextElementSibling || item.previousElementSibling;
      item.remove();
      list.hidden = !list.children.length;
      say(list.hidden ? 'No vaults yet. Open a folder of notes, or create a new one.' : '');
      (next?.querySelector('button') || $('open')).focus();
      edge();
    } catch (err) { dismiss.disabled = false; say(err.message); }
  });
  item.append(dismiss);
  return item;
}

async function enter(root) {
  if (busy) return;
  busy = true;
  document.body.classList.add('is-leaving');
  const result = await api.open(root).catch((err) => ({ ok: false, error: err.message }));
  if (result.ok) return;
  document.body.classList.remove('is-leaving');
  busy = false;
  say(result.error);
}

// --- controls -------------------------------------------------------------------------------

async function choose(ask, then = enter) {
  if (busy) return;
  const result = await ask().catch((err) => ({ error: err.message }));
  if (result?.error) say(result.error);
  else if (result?.root) then(result.root);
}

// A plain folder chosen with Open, or a plain vault in the list, is offered encryption first; the rest open as they did.
const convert = convertStep(api, { go, enter });
// Settings → Vaults → Encrypt a folder shows this window on that folder's prompt.
api.onEncryptFolder?.((root) => { if (!busy) convert(root); });
const networkPage = networkSteps(api, { go, busy: () => busy });
$('networks').addEventListener('click', () => networkPage.show());
$('open').addEventListener('click', () => choose(api.pick, convert));
const share = shareSteps(api, { go, enter, busy: () => busy });
$('create').addEventListener('click', () => { if (!busy) share.showCreate(); });
$('auto').addEventListener('click', () => { if (!busy) auto?.show(); });

/** A fade at the foot of the list while more rows sit below it, so none is cut mid-row. */
function edge() {
  list.classList.toggle('is-clipped', list.scrollTop + list.clientHeight < list.scrollHeight - 2);
}
list.addEventListener('scroll', edge, { passive: true });

/* Arrow keys walk the rows; Enter with nothing focused opens the last vault. The buttons
   answer Enter and Space themselves. */
window.addEventListener('keydown', (event) => {
  if (event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'i' && !event.target.closest('input,textarea,[contenteditable="true"]')) { event.preventDefault(); networkPage.show(); return; }
  if (auto?.isOpen() || share.isOpen() || document.body.dataset.view !== 'home') return;
  const rows = [...list.querySelectorAll('.launch-row:not([aria-disabled])')];
  const at = rows.indexOf(document.activeElement);
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    rows[at < 0 ? (step > 0 ? 0 : rows.length - 1) : (at + step + rows.length) % rows.length]?.focus();
  } else if (event.key === 'Enter' && document.activeElement === document.body) {
    list.querySelector('.launch-row[data-last]')?.click();
  } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'o') {
    event.preventDefault();
    $('open').click();
  } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'n') {
    event.preventDefault();
    $('create').click();
  }
});

// --- start ----------------------------------------------------------------------------------

(async function start() {
  const { vaults = [], platform = '', place, assistant = null } = await api.list().catch(() => ({}));
  document.body.dataset.platform = platform;
  await keysStep(api, go); // first-run setup or the lock screen, before any vault is listed
  go('home');
  if (place) auto = autoStep(api, place, assistant);

  list.append(...vaults.map(row));
  list.hidden = vaults.length === 0;
  if (!vaults.length) say('No vaults yet. Open a folder of notes, or create a new one.');
  await networkPage.ready();
  const lastIndex = vaults.findIndex((v) => v.last && v.exists);
  const lastRow = list.querySelectorAll('.launch-row')[lastIndex];
  if (lastRow) lastRow.dataset.last = '';

  // The note and the buttons follow the last row on the same stagger.
  note.style.setProperty('--i', vaults.length);
  const actions = [...document.querySelectorAll('.launch-actions button')];
  const after = 340 + vaults.length * 45 + 60;
  actions.forEach((button, i) => {
    button.style.setProperty('--i', i);
    button.style.setProperty('--after', `${after}ms`);
  });

  // Fonts first, briefly: the name should not swap face halfway through settling.
  await Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 250))]);
  requestAnimationFrame(() => { edge(); document.body.classList.add('is-in'); });
})();
