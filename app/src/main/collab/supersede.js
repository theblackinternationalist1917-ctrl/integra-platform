'use strict';
/*
 * A person's own text about to be, or just, overtaken by a sync: merged with other members' changes after
 * both sides moved, kept as a conflicted copy, or set aside. The app's edit history (history.js) is where
 * people look for earlier versions of a note, so each such moment is announced here and recorded there as
 * "sync replaced your text", with the text from before — whatever the merge did, it can be put back.
 */
const MAX_TEXT = 2 * 1024 * 1024; // the history keeps notes, not blobs

/** `why`: 'merged' (both sides changed), 'conflict' (kept as a copy), 'aside' (set aside, see setAside.js). */
function note(shared, relPath, local, current, why) {
  try {
    const text = Buffer.isBuffer(local) ? (local.includes(0) ? null : local.toString('utf8')) : local;
    if (typeof text !== 'string' || !text || text.length > MAX_TEXT || text === current || !/\.(md|markdown|txt)$/i.test(relPath)) return;
    shared.emit('superseded', { relPath, local: text, current: typeof current === 'string' ? current : '', why });
  } catch { /* the history is a convenience; a sync never waits on it */ }
}
module.exports = { note };
