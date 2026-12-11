/*
 * Shared vaults in the window: the title bar's people and Share button, the people in the
 * open note, a dot in the file list on notes others have open, and re-opening the note live
 * when the vault becomes shared (or plain again after leaving).
 */
import { recoveryView } from './recoveryView.js';
import { sharePanel } from './sharePanel.js';
import { quickNotesSetup } from './quickNotesView.js';
import { upNextVault } from './goalPath.js';
import { initials } from './presenceState.js';
import { noteComments } from './commentsView.js';
import { plainError } from './dom.js';

const $ = (id) => document.getElementById(id);
const MAX_FACES = 5;

function face(person) {
  const node = document.createElement('span');
  node.className = 'face';
  node.textContent = initials(person.name);
  node.title = person.name;
  node.style.setProperty('--member', person.color);
  return node;
}

/** One entry per person (a member with two windows is still one face). */
function people(list) {
  const seen = new Map();
  for (const person of list) seen.set(`${person.name}\u0000${person.colorIndex}`, person);
  return [...seen.values()];
}

export function collabSetup({ api, collab, editor, tree, setStatus, pages }) {
  const onRemove = async (member) => {
    try { await api.collab.remove(member.device); setStatus(`Removed ${member.alias}; everyone else moved to a new key`); await collab.refresh(); }
    catch (error) { const text = plainError(error); if (!/cancelled/.test(text)) setStatus(text); }
  };
  const area = $('share-area'), faces = $('share-people'), button = $('share-button'), inNote = $('note-people');
  if (!api.collab || !area) return { redraw() {} };
  // Comments on the open note: its marks go into the editor as it opens (commentsView.js).
  editor.comments = noteComments({ api, editor, setStatus, head: inNote });
  const recovery = recoveryView({ api, editor, setStatus });
  const panel = sharePanel({ api, collab, anchor: button, setStatus, onRemove });
  // Quick notes are personal and live in every vault (quickNotesView.js); Community lives beside them
  // in the header (communitySetup.js), as the panel's chat page.
  const notes = pages ? quickNotesSetup({ api, pages, collab, setStatus }) : { sync() {} };
  // The right panel opens each vault on Up next (goalPath.js) — in a shared vault, on its shared plan.
  let landedIn = collab.state?.root || null;
  let wasShared = false;

  function redraw() {
    const everyone = people(collab.presence());
    faces.replaceChildren(...everyone.slice(0, MAX_FACES).map(face));
    if (everyone.length > MAX_FACES) faces.append(Object.assign(document.createElement('span'), { className: 'face face-more', textContent: `+${everyone.length - MAX_FACES}` }));
    const here = collab.session ? people(collab.presence().filter((p) => p.note === collab.session.docId)) : [];
    inNote.replaceChildren(...here.map(face));
    inNote.title = here.length ? `Also here: ${here.map((p) => p.name).join(', ')}` : '';
    // The file list: a dot on each note someone else has open.
    for (const row of document.querySelectorAll('.tree .row[data-present]')) { row.removeAttribute('data-present'); row.style.removeProperty('--member'); }
    for (const person of everyone) {
      if (!person.path) continue;
      const row = [...document.querySelectorAll('.tree .row[data-path]')].find((r) => r.dataset.path === person.path);
      if (row) { row.dataset.present = person.name; row.style.setProperty('--member', person.color); }
    }
  }

  collab.onDocumentState = (state, detail) => {
    editor.reportSave(state, detail);
    if (state === 'saved-local' || state === 'recovered-local') {
      const permission = collab.permission(editor.path);
      editor.setWritable(permission.writable, permission.reason || '');
    }
  };
  collab.onReset = () => editor.setWritable(false, 'Permissions changed — reopening the shared note');
  collab.onRecoveryFailure = () => {
    editor.setWritable(false, 'Unsaved edits could not be backed up — copy this text before reopening');
    setStatus('Could not save a private recovery copy of unsaved shared edits; copy the text before reopening');
  };
  // More files than before that the vault cannot share: said once, in the status line.
  let notShared = { id: null, count: 0 };
  collab.onChange = async (state, { reset = false } = {}) => {
    recovery.sync(state);
    const vault = state?.vault, count = vault?.notSharedCount || 0;
    if (vault?.id && vault.id === notShared.id && count > notShared.count) {
      setStatus(`${count} file${count === 1 ? '' : 's'} in this vault could not be shared — they are untouched; the Share panel says why`);
    }
    notShared = { id: vault?.id || null, count };
    area.hidden = !state?.open;
    button.classList.toggle('is-shared', collab.shared);
    redraw();
    panel.refresh();
    notes.sync();
    if (state?.open) upNextVault(state.root, state.vault?.id);
    if (pages && state?.open && state.root && state.root !== landedIn) {
      const previous = landedIn; landedIn = state.root;
      if (previous && pages.page) pages.close();
    }
    if (editor.isOpen) {
      const permission = collab.permission(editor.path);
      editor.setWritable(permission.writable, permission.reason || (permission.readOnly ? 'Read-only for members — administrators may edit the contents' : ''));
    }
    // A join may open the file before its permission checkpoints arrive. Becoming
    // ready must attach that file to the live document, even with the same policy hash.
    // A reset also invalidates an editor session that still points at the old replica.
    const changed = collab.shared !== wasShared;
    wasShared = collab.shared;
    const ready = collab.shared && vault?.permissionsReady === true;
    const unbound = !editor.shared || editor.session !== collab.session;
    if (!vault?.recovery?.blocked && editor.isOpen && (!collab.shared || ready)
      && (reset || (changed && editor.shared !== collab.shared) || (ready && unbound))) {
      await tree.onOpen(editor.path);
    }
  };
  // Someone moved or typed: their names show again for a moment (collab.css fades them).
  const wake = () => {
    for (const label of document.querySelectorAll('.cm-editor .cm-ySelectionInfo')) {
      label.style.animation = 'none';
      void label.offsetWidth;
      label.style.animation = '';
    }
  };
  collab.onPresence = () => { redraw(); panel.refresh(); requestAnimationFrame(wake); };
  window.addEventListener('integra:vault-opened', () => collab.refresh());
  collab.refresh();
  return { redraw, refresh: () => collab.refresh() };
}
