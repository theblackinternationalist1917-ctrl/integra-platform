'use strict';
/**
 * Auto's build: the assistant fills a brand-new vault while only the launch window is open.
 *
 * One turn, in the main process, in a folder the launcher has just made. The assistant drafts
 * every file as a proposal; the engine accepts nothing mid-turn, so once the turn ends each
 * *new* file is written, in order. A proposal to change an existing file is never written
 * here — in a folder made moments ago there is none, and a build must not be the thing that
 * quietly rewrites one. The vault window opens only after this returns.
 */

/** The request the person's description is wrapped in. */
const BUILD = 'This vault is new and empty. Build it for the purpose below: create every folder and file '
  + 'it describes. Call propose_edit once per file, with a path such as "Folder/Note.md" (folders are made '
  + 'from the paths), and make all the calls; every file is written when you finish. Include an index '
  + 'note that links the others with [[wikilinks]]. Give every file real starting content, not '
  + 'placeholders. Create the files rather than describing them.\n\nPurpose: ';

/** The note the vault opens on, when the build made one. */
const INDEX = /(^|\/)(index|home|readme|start here|overview)\.md$/i;

/**
 * @param {{request: Function, subscribe: Function}} session a session in the new vault
 * @param {string} purpose what the person said the vault is for
 * @param {(update: {type: string, path?: string, text?: string}) => void} report progress
 *   for the launcher: `phase`, `drafted`, `created`, `failed`. Paths and short text only.
 * @param {{makeFolder?: (relPath: string) => Promise<void>}} [options] how to make an empty folder in
 *   the new vault. A build that lays out structure (Apple Intelligence's: a `structure` event
 *   listing folders) gets them made before its files are written; without it they are skipped.
 * @returns {Promise<{status: string, created: string[], first: string|null, error: string|null}>}
 */
async function buildVault(session, purpose, report, { makeFolder, turnLimitMs = 15 * 60000 } = {}) {
  const epoch = session.generation;
  const current = () => { if (epoch !== session.generation) throw new Error('Build session changed'); };
  let turnId = null;
  const drafts = [];
  const folders = [];
  let error = null;
  let finish;
  const ended = new Promise((resolve) => { finish = resolve; });
  const timer = setTimeout(() => finish({ status: 'timed out', message: 'The build took too long' }), turnLimitMs);
  const unsubscribe = session.subscribe((event) => {
    if (event.type === 'reset' || epoch !== session.generation) { finish({ status: 'reset', message: 'Build session changed' }); return; }
    if (event.turn_id) { if (turnId && event.turn_id !== turnId) return; turnId = event.turn_id; }
    if (event.type === 'progress' && event.message) report({ type: 'phase', text: event.message });
    if (event.type === 'proposal' && event.proposal?.exists === false) {
      drafts.push(event);
      report({ type: 'drafted', path: event.proposal.path });
    }
    if (event.type === 'structure' && Array.isArray(event.folders)) folders.push(...event.folders.filter((f) => typeof f === 'string'));
    if (event.type === 'error') error = event.message;
    if (event.type === 'unavailable') finish({ status: 'unavailable', message: event.message });
    if (event.type === 'done') finish(event);
  });
  let outcome;
  try {
    report({ type: 'phase', text: 'Starting the assistant' });
    // `build` lets an engine with Apple Intelligence on for Auto build its own way (build_apple.py);
    // any other engine reads the message, as before.
    const requested = session.request('turn', { message: BUILD + purpose, active_note: {}, build: purpose }).then(result => {
      if (result?.turn_id) turnId = result.turn_id;
      return ended;
    });
    outcome = await Promise.race([requested, ended]);
  } catch (err) {
    outcome = { status: 'failed', message: err.message };
  } finally {
    clearTimeout(timer); unsubscribe();
  }

  // A stopped turn's drafts are gone from the engine; writing any of them is not what Stop means.
  if (epoch !== session.generation) outcome = { status: 'reset', message: 'Build session changed' };
  if (!['completed', 'incomplete'].includes(outcome.status)) { drafts.length = 0; folders.length = 0; }
  const created = [];
  if (folders.length && makeFolder) {
    report({ type: 'phase', text: 'Making the folders' });
    for (const folder of folders) {
      try { current(); await makeFolder(folder); current(); report({ type: 'created', path: `${folder}/` }); } catch (err) { report({ type: 'failed', path: `${folder}/`, text: err.message }); }
    }
  }
  if (drafts.length) report({ type: 'phase', text: 'Writing the files' });
  for (const draft of drafts) {
    const { path } = draft.proposal;
    try {
      current();
      const result = await session.request('proposal.accept', { proposal_id: draft.proposal_id });
      current();
      if (result?.ok === false) throw new Error(result.message || 'it changed on disk');
      created.push(path);
      report({ type: 'created', path });
    } catch (err) {
      report({ type: 'failed', path, text: err.message });
    }
  }
  if (epoch !== session.generation) outcome = { status: 'reset', message: 'Build session changed' };
  return {
    status: outcome.status,
    created,
    first: created.find((file) => INDEX.test(file)) || created[0] || null,
    error: outcome.message || error,
  };
}

module.exports = { buildVault, BUILD, INDEX };
