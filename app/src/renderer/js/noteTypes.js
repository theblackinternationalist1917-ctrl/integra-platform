/*
 * What "New" can make, from the Files header's button, the tree's right-click menus and the keys:
 *
 *   Note           ⇧N   markdown, as ever
 *   Document       ⇧D   a Word document (.docx), in Integra's Word editor (docxReader.js)
 *   Spreadsheet    ⇧S   an Excel workbook (.xlsx), in Integra's grid (sheetReader.js)
 *   Presentation   ⇧P   a deck (.slides), in Integra's slide editor (deckReader.js)
 *
 * Each is an ordinary file in the vault that other apps open as they are — a document opens in
 * Word or Pages, a workbook in Excel or Numbers; a presentation is readable JSON. (Any note can still
 * be played as slides too: slides.js.)
 */

import { menu } from './contextMenu.js';
import { formatCombo } from './keys.js';
import { blankDocx, blankXlsx } from './officeBlank.js';
import { newDeck, serialize } from './deckModel.js';
import { plainError } from './dom.js';

export const TYPES = [
  { kind: 'note', label: 'Note', action: 'newNote' },
  { kind: 'document', label: 'Document', action: 'newDocument' },
  { kind: 'spreadsheet', label: 'Spreadsheet', action: 'newSpreadsheet' },
  { kind: 'presentation', label: 'Presentation', action: 'newPresentation' },
];

const join = (dir, name) => (dir ? `${dir}/${name}` : name);
const stamp = () => new Date().toISOString().slice(0, 10);

export function noteTypes({ api, tree, refresh, setStatus, getFiles, newNote, getBindings }) {
  /** `Untitled 2026-10-12.ext`, or the first free `… 2`, `… 3`. */
  function freeName(dir, ext) {
    const taken = new Set(getFiles().map((f) => f.path.toLowerCase()));
    let name = `Untitled ${stamp()}${ext}`;
    for (let n = 2; taken.has(join(dir, name).toLowerCase()); n += 1) name = `Untitled ${stamp()} ${n}${ext}`;
    return name;
  }

  async function create(kind, dir) {
    if (kind === 'note') return newNote(dir);
    try {
      const [ext, files, bytes] = kind === 'document' ? ['.docx', api.docxFile, blankDocx()]
        : kind === 'spreadsheet' ? ['.xlsx', api.xlsxFile, blankXlsx()]
          : ['.slides', api.slidesFile, new TextEncoder().encode(serialize(newDeck()))];
      const path = await files.create(join(dir, `new${ext}`), bytes, freeName(dir, ext));
      await refresh();
      await tree.onOpenFile(path);
      tree.reveal(path);
    } catch (error) {
      setStatus(`Could not create a ${kind}: ${plainError(error)}`);
    }
  }

  /** The list of kinds, at (x, y): the Files header's button, or a folder's right-click menu. */
  const entries = (dir) => TYPES.map((t) => ({
    label: t.kind === 'note' ? 'New note' : `New ${t.label.toLowerCase()}`,
    key: getBindings?.()[t.action] ? formatCombo(getBindings()[t.action], api.platform) : '',
    run: () => create(t.kind, dir),
  }));
  const menuAt = (x, y, dir) => menu(x, y, entries(dir));

  return { create, menuAt, entries };
}
