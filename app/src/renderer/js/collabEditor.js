/*
 * What a note in a shared vault adds to the editor: the live binding (every keystroke into
 * the shared document, every member's keystroke out of it), their cursors, and an undo that
 * takes back only your own typing.
 */
import { keymap } from '@codemirror/view';
import { yCollab, yUndoManagerKeymap, ySyncAnnotation } from 'y-codemirror.next';

/** Comments' marks in the editor (commentsMarks.js), for a note open live. */
export { commentMarks } from './commentsMarks.js';

export function sharedExtensions(session) {
  return [yCollab(session.ytext, session.awareness, { undoManager: session.undoManager })];
}

export const sharedKeymap = keymap.of(yUndoManagerKeymap);

/** A change that came from another member (allowed even while the note is being read). */
export const isRemote = (tr) => Boolean(tr.annotation(ySyncAnnotation));
