/*
 * An open PDF that changes on disk: a member of a shared vault marked it up (the vault syncs PDFs
 * as whole files), or Finder or another app replaced it.
 *
 * Nothing of yours made here: the newer file is shown in place, at the same page.
 * Marks or page changes of yours that the newer file does not contain: yours are kept beside it as
 * "name (conflicted copy).pdf" — the shared vault's own word for a version it could not merge —
 * and the newer file is shown. Nothing is dropped and nothing is guessed at.
 *
 * Whether the newer file contains your saved marks is a fact, not a guess: PDF.js saves by
 * appending, so a file made from your last save begins with exactly those bytes. `ctx.base` is
 * the fingerprint of the bytes this document last read or wrote.
 */

import { nameOf, plain } from './pdfLib.js';

const POLL_MS = 4000;
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** `{ length, hash }` of the first `length` bytes: enough to tell later whether a file still begins with them. */
export async function fingerprint(bytes, length = bytes.length) {
  return { length, hash: hex(await crypto.subtle.digest('SHA-256', bytes.subarray(0, length))) };
}

async function beginsWith(bytes, print) {
  return Boolean(print) && bytes.length >= print.length && (await fingerprint(bytes, print.length)).hash === print.hash;
}

export function pdfSync(ctx) {
  const { api, setStatus } = ctx;
  let timer = null;
  // The vault's change events are debounced in main; a short wait more lets a sync finish writing.
  api.vault.onChanged(() => { clearTimeout(timer); timer = setTimeout(check, 400); });
  // And a look every few seconds regardless (one stat): main hides changes to a file for a moment
  // after Integra writes it, as echoes of that write, and a member's version can land inside it.
  setInterval(() => { if (ctx.doc && !document.hidden) check(); }, POLL_MS);

  async function check() {
    const { doc, path, file, editing } = ctx;
    if (!doc || !file || !editing) return;
    const now = await api.pdfFile.stat(path);
    if (!now || (now.mtimeMs === file.mtimeMs && now.size === file.size)) return; // gone (the tree says so), or our own write
    // Never under a pen that is down or a text box being typed: look again once it is done.
    if (editing.active()) { clearTimeout(timer); timer = setTimeout(check, 800); return; }
    await editing.exclusive(async () => {
      if (ctx.doc !== doc) return;
      editing.commit();
      const theirs = await api.pdfFile.read(path);
      if (ctx.doc !== doc) return;
      const keepMine = editing.marked() && (editing.unsaved() || !(await beginsWith(theirs.bytes, ctx.base)));
      let note = 'Updated to the newer version of this PDF';
      if (keepMine) {
        try {
          const bytes = await doc.saveDocument();
          const made = await api.pdfFile.create(path, bytes, `${nameOf(path).replace(/\.pdf$/i, '')} (conflicted copy).pdf`);
          note = `This PDF changed elsewhere while you were marking it — your version is “${nameOf(made)}”`;
        } catch (error) {
          setStatus(`This PDF changed elsewhere, and your marks could not be kept — ${plain(error)}`);
          return; // the newer file is not shown over marks that were not kept
        }
      }
      await ctx.reader.reload(theirs.bytes, { mtimeMs: theirs.mtimeMs, size: theirs.size });
      setStatus(note);
    });
  }

  return { check };
}
