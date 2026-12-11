/*
 * Pasting and dropping attachments.
 *
 * The goal is that adding an image feels like adding one in a word processor: paste, and it
 * is there. No dialog, no filename to invent, no folder to choose. Everything that makes
 * that possible happens out of sight — the bytes are hashed, written once, and linked with
 * ordinary markdown.
 *
 * A placeholder goes in at the caret immediately and is replaced when the write returns.
 * Writing a few megabytes is fast but not instant, and a caret that sits still for a beat
 * after a paste reads as a dropped keystroke.
 */

import { EditorView } from '@codemirror/view';

/** Extensions we will render inline. Anything else is stored but linked, not shown. */
const RENDERABLE = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i;

let ticket = 0;

/** Markdown for a stored file: an image embed when we can show it, a link when we cannot. */
function markdownFor(link, name) {
  // Spaces are the only character a hashed name can never contain, but a link is a link and
  // encoding it costs nothing.
  const encoded = link.replace(/ /g, '%20');
  return RENDERABLE.test(link) ? `![](${encoded})` : `[${name || 'attachment'}](${encoded})`;
}

/** The image files on a clipboard or a drop, in the order they were offered. */
function filesFrom(dataTransfer) {
  if (!dataTransfer) return [];
  const out = [];
  for (const item of dataTransfer.items ?? []) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (file) out.push(file);
  }
  // Some drag sources populate `files` but not `items`.
  if (!out.length) out.push(...(dataTransfer.files ?? []));
  return out.filter((file) => file.type.startsWith('image/'));
}

/**
 * Replace a placeholder wherever it currently is.
 *
 * By search rather than by remembered offset. The write is asynchronous and the document is
 * live — text typed above the placeholder moves it, and an offset captured beforehand would
 * splice the replacement into the middle of whatever was typed. The token is unique per
 * paste, so finding it is unambiguous; not finding it means the placeholder was deleted
 * while the write was in flight, and the right response to that is to do nothing.
 */
function replacePlaceholder(view, token, replacement) {
  const doc = view.state.doc.toString();
  const at = doc.indexOf(token);
  if (at === -1) return;
  view.dispatch({ changes: { from: at, to: at + token.length, insert: replacement } });
}

/** Store one file, then swap its placeholder for the real link. */
async function place(view, file, token, { vault, notePath, onStatus }) {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const stored = await vault.storeMedia(bytes, file.type, notePath);
    replacePlaceholder(view, token, markdownFor(stored.link, file.name));
    onStatus?.(stored.deduped ? 'Already in this vault' : 'Image added');
  } catch (error) {
    // The placeholder goes away either way. An image that silently vanishes on paste is
    // indistinguishable from one that never arrived, so the failure is said out loud
    // instead of being left in the document as debris.
    replacePlaceholder(view, token, '');
    onStatus?.(`Could not add image: ${error.message}`);
  }
}

/**
 * The extension: handles paste and drop of image files.
 *
 * @param {object} options `{ vault, getNotePath(), onStatus(text) }`
 */
export function attachments({ vault, getNotePath, onStatus }) {
  const handle = (view, files, at) => {
    const notePath = getNotePath?.();
    // Not while reading: the file would be written and its link then refused by the editor.
    if (!notePath || !files.length || view.state.readOnly) return false;

    let cursor = at ?? view.state.selection.main.from;
    for (const file of files) {
      ticket += 1;
      const token = `![adding image ${ticket}…]()`;
      view.dispatch({
        changes: { from: cursor, to: cursor, insert: token },
        selection: { anchor: cursor + token.length },
        scrollIntoView: true,
      });
      cursor += token.length;
      place(view, file, token, { vault, notePath, onStatus });
    }
    return true;
  };

  return EditorView.domEventHandlers({
    paste(event, view) {
      const files = filesFrom(event.clipboardData);
      if (!files.length) return false; // an ordinary text paste, left entirely alone
      event.preventDefault();
      return handle(view, files);
    },

    dragover(event) {
      // Without this the window navigates to the dropped file and the app is simply gone.
      if (event.dataTransfer?.types?.includes('Files')) event.preventDefault();
      return false;
    },

    drop(event, view) {
      const files = filesFrom(event.dataTransfer);
      if (!files.length) return false;
      event.preventDefault();
      // Dropped where the pointer is, not where the caret was: the drop is itself the
      // gesture that says where it goes.
      const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
      return handle(view, files, at ?? undefined);
    },
  });
}
