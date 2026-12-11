/*
 * The launch window's Open-a-folder step. A plain folder is offered encryption: "Encrypt <name>?" with its counts,
 * then the run (a count and the current file, pausable), then one question about the plain originals left beside
 * the vault. Anything else (already encrypted, shared, no keys yet) opens as it always did. Nothing here sees a
 * note, only names and counts.
 */
import { plainError as plain } from './dom.js';
const $ = (id) => document.getElementById(id);
const n = (v) => v.toLocaleString();
const size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
const WHY = { link: 'links', special: 'special files', permission: 'files it cannot read', unreadable: 'files it cannot read', 'too-large': 'files over 4 GB', name: 'files with unusual names', changed: 'files that changed' };
const leftText = (left = {}) => {
  const parts = Object.entries(left).map(([why, count]) => `${n(count)} ${WHY[why] || 'items'}`);
  return parts.length ? `Stay in place: ${parts.join(', ')}.` : '';
};

export function convertStep(api, { go, enter }) {
  const el = { title: $('convert-title'), sub: $('convert-sub'), left: $('convert-left'), bar: $('convert-bar'), file: $('convert-file'), status: $('convert-status'), no: $('convert-no'), alt: $('convert-alt'), go: $('convert-go') };
  let root = '';
  let onGo = null, onAlt = null, onNo = null;

  function view({ title, sub = '', left = '', go: goLabel, alt = '', no = 'Cancel', progress = false, status = '' }) {
    el.title.textContent = title; el.sub.textContent = sub;
    el.left.textContent = left; el.left.hidden = !left;
    el.bar.hidden = el.file.hidden = !progress;
    el.status.textContent = status;
    el.go.hidden = !goLabel; el.go.textContent = goLabel || '';
    el.alt.hidden = !alt; el.alt.textContent = alt;
    el.no.hidden = !no; el.no.textContent = no;
    go('convert');
    (goLabel ? el.go : el.no).focus();
  }
  const home = () => go('home');
  const handlers = (go1, alt, no) => { onGo = go1; onAlt = alt; onNo = no || home; };
  el.go.addEventListener('click', () => onGo?.());
  el.alt.addEventListener('click', () => onAlt?.());
  el.no.addEventListener('click', () => onNo?.());
  api.onEncrypt(({ done, total, current }) => {
    el.bar.max = Math.max(total, 1); el.bar.value = done;
    el.sub.textContent = `${n(done)} of ${n(total)}`;
    el.file.textContent = current || '';
  });

  async function run(finishing) {
    view({ title: finishing ? 'Finishing' : 'Encrypting', sub: 'Starting…', go: '', no: 'Pause', progress: true });
    handlers(null, null, () => { el.no.disabled = true; api.encryptPause(); });
    el.no.disabled = false;
    const out = await api.encrypt(root).catch((e) => ({ error: plain(e) }));
    el.no.disabled = false;
    if (out.error) return view({ title: 'Not finished', sub: out.error, go: 'Try again', no: 'Back', status: '' }), handlers(() => run(true), null, home);
    const left = leftText(out.left);
    if (out.status === 'paused') { view({ title: 'Paused', sub: `${n(out.converted)} files done`, left, go: 'Resume', no: 'Back' }); return handlers(() => run(true), null, home); }
    if (out.status === 'retry') { view({ title: 'Some files changed', sub: 'Run it again to finish them.', left, go: 'Run again', no: 'Back' }); return handlers(() => run(true), null, home); }
    if (out.status === 'blocked') { view({ title: 'Needs a look', sub: 'Something in the folder has the name of a vault part, so it was left as it is.', left, go: '', no: 'Back' }); return handlers(null, null, home); }
    // Done: the one question about the plain originals, now sitting beside the vault.
    view({ title: 'Encrypted', sub: `${n(out.converted)} files. The plain originals are in “${out.originals}”.`, left, go: 'Move to Trash', alt: 'Keep beside the vault', no: '' });
    const answer = (choice) => async () => {
      const r = await api.originals(root, choice).catch((e) => ({ error: plain(e) }));
      if (r.error) { el.status.textContent = r.error; return; }
      enter(root);
    };
    handlers(answer('trash'), answer('keep'), null);
  }

  /** Called with a folder the person chose. Resolves once it has been dealt with (opened, or left on a page). */
  return async function open(chosen) {
    root = chosen;
    const check = await api.encryptCheck(root).catch((e) => ({ action: 'open', error: plain(e) }));
    if (check.action === 'open') return enter(root);
    if (check.action === 'finish') {
      view({ title: `Finish encrypting ${check.name}?`, go: 'Finish', alt: '', no: 'Cancel' });
      return handlers(() => run(true), null, home);
    }
    view({ title: `Encrypt ${check.name}?`, sub: `${n(check.files)} files · ${size(check.bytes)}`, left: leftText(check.left), go: 'Encrypt', alt: 'Open as is', no: 'Cancel' });
    handlers(() => run(false), () => enter(root), home);
  };
}
