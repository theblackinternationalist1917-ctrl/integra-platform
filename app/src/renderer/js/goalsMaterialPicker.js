/*
 * Choosing material for something the AI writes (a plan, a course): notes searched from the vault
 * or dragged from the file tree, and files — PDF, Word, text — dropped from the file manager or
 * chosen in a picker, each a chip that can be removed. Files are read here (pdfText.js); notes
 * are read by the main process when the work starts.
 */

import { rank } from './fuzzy.js';
import { el, gicon, plainError, carriesPaths, droppedPaths } from './goalsKit.js';
import { readFile, ACCEPT } from './pdfText.js';

export function materialPicker({ api, getFiles }) {
  const chosen = [];
  const chips = el('div', 'gw-chips');
  const drawChips = () => chips.replaceChildren(...chosen.map((s, i) => {
    const chip = el('span', `gw-chip${s.error ? ' is-bad' : ''}`);
    chip.append(gicon(s.kind === 'note' ? 'note' : 'file'), el('span', null, s.error || s.name));
    const x = el('button', 'gw-chip-x', '×');
    x.type = 'button';
    x.title = 'Remove';
    x.addEventListener('click', () => { chosen.splice(i, 1); drawChips(); });
    chip.appendChild(x);
    return chip;
  }));

  const drop = el('div', 'gw-drop');
  const picker = el('input');
  picker.type = 'file';
  picker.multiple = true;
  picker.accept = ACCEPT;
  picker.hidden = true;
  const choose = el('button', 'g-link', 'choose files');
  choose.type = 'button';
  choose.addEventListener('click', () => picker.click());
  const noteSearch = el('input', 'gw-input gw-search');
  noteSearch.placeholder = 'Add notes from this vault…';
  const results = el('ul', 'gw-results');
  const lead = el('p', 'gw-drop-lead');
  lead.append(document.createTextNode('Drag notes here from the file tree, drop PDFs, Word or text files from your file manager, or '), choose);
  drop.append(noteSearch, results, lead, picker);

  const addFiles = async (files) => {
    for (const file of files) {
      const entry = { kind: 'text', name: file.name, text: '', reading: true };
      chosen.push(entry);
      drawChips();
      try { Object.assign(entry, await readFile(file, api)); } catch (e) { entry.error = plainError(e); }
      entry.reading = false;
      drawChips();
    }
  };
  picker.addEventListener('change', () => { addFiles([...picker.files]); picker.value = ''; });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('is-over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('is-over');
    // From the file tree: notes are read from the vault; anything else is added from your file manager.
    if (carriesPaths(e)) {
      for (const path of droppedPaths(e)) {
        if (chosen.some((s) => s.path === path)) continue;
        const name = path.split('/').pop();
        chosen.push(/\.(md|markdown|txt)$/i.test(path) ? { kind: 'note', path, name: name.replace(/\.(md|markdown|txt)$/i, '') }
          : { kind: 'note', path, name, error: `${name}: add files other than notes with “choose files”` });
      }
      drawChips();
      return;
    }
    addFiles([...e.dataTransfer.files]);
  });
  noteSearch.addEventListener('input', () => {
    const q = noteSearch.value.trim();
    const hits = q ? rank(q, getFiles(), (f) => f.path, { paths: true }).slice(0, 6) : [];
    results.replaceChildren(...hits.map(({ item }) => {
      const li = el('li');
      const b = el('button', 'gw-result');
      b.type = 'button';
      b.append(gicon('note'), el('span', null, item.path.replace(/\.md$/i, '')));
      b.addEventListener('click', () => {
        if (!chosen.some((s) => s.path === item.path)) chosen.push({ kind: 'note', path: item.path, name: item.name.replace(/\.md$/i, '') });
        noteSearch.value = ''; results.replaceChildren(); drawChips(); noteSearch.focus();
      });
      li.appendChild(b);
      return li;
    }));
  });

  return {
    drop, chips,
    /** Whether a file is still being read. */
    reading: () => chosen.some((s) => s.reading),
    /** The material as the main process takes it: notes by path, files as their text. */
    sources: () => chosen.filter((s) => !s.error).map((s) => (s.kind === 'note' ? { kind: 'note', path: s.path } : { kind: 'text', name: s.name, text: s.text })),
  };
}
