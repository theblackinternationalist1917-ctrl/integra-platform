/* Copy Finder files/folders into the sidebar; move existing vault items onto folders. */
import { plainError } from './dom.js';
const MIME = 'application/x-integra-paths';
const dirOf = path => path && !/^[a-z][a-z0-9+.-]*:/i.test(path) && path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';

export function sidebarDrop({ panel, tree, api, refresh, setStatus, beforeMove }) {
  const hint = document.createElement('div');
  hint.className = 'sidebar-drop-hint'; hint.hidden = true; hint.setAttribute('role', 'status');
  panel.append(hint);
  let hovered = null, expand = null, busy = false, generation = 0;
  const accepts = event => [...(event.dataTransfer?.types || [])].some(type => type === 'Files' || type === MIME);
  const rowFor = dir => dir ? tree.root.querySelector(`.row[data-kind="dir"][data-path="${CSS.escape(dir)}"]`) : null;
  function target(event) {
    const row = event.target.closest('.row');
    const dir = row && tree.root.contains(row) ? (row.dataset.kind === 'dir' ? row.dataset.path : dirOf(row.dataset.path)) : '';
    return { dir, row: rowFor(dir) };
  }
  function clear() {
    clearTimeout(expand); expand = null;
    hovered?.row?.classList.remove('is-drop-target'); hovered = null;
    panel.classList.remove('is-drop-target'); hint.hidden = true;
  }
  function mark(destination, internal) {
    panel.classList.add('is-drop-target');
    hint.hidden = false;
    hint.textContent = `${internal ? 'Move' : 'Copy'} into ${destination.dir ? `“${destination.dir}”` : 'vault'}`;
    if (hovered?.row === destination.row && hovered?.dir === destination.dir) return;
    hovered?.row?.classList.remove('is-drop-target'); clearTimeout(expand);
    hovered = destination; destination.row?.classList.add('is-drop-target');
    if (destination.row && tree.collapsed.has(destination.dir)) {
      expand = setTimeout(() => {
        tree.collapsed.delete(destination.dir); tree.render();
        hovered.row = rowFor(destination.dir); hovered.row?.classList.add('is-drop-target');
      }, 600);
    }
  }
  const over = event => {
    if (!accepts(event)) return;
    event.preventDefault(); event.stopPropagation();
    const internal = [...event.dataTransfer.types].includes(MIME);
    event.dataTransfer.dropEffect = busy ? 'none' : internal ? 'move' : 'copy';
    if (!busy) mark(target(event), internal);
  };
  panel.addEventListener('dragenter', over);
  panel.addEventListener('dragover', over);
  panel.addEventListener('dragleave', event => { if (!panel.contains(event.relatedTarget)) clear(); });
  panel.addEventListener('drop', async event => {
    if (!accepts(event)) return;
    event.preventDefault(); event.stopPropagation();
    const destination = target(event), internal = event.dataTransfer.getData(MIME);
    const files = [...event.dataTransfer.files]; // Drag data is only readable during this event.
    const owner = generation;
    clear();
    if (busy) { setStatus('Wait for the current drop to finish.'); return; }
    busy = true; panel.setAttribute('aria-busy', 'true');
    try {
      let made;
      if (internal) {
        const paths = JSON.parse(internal);
        if (!Array.isArray(paths) || paths.some(path => typeof path !== 'string')) throw new Error('Invalid dragged files');
        await beforeMove?.();
        if (owner !== generation) throw new Error('Vault changed during the drop; try again.');
        made = (await api.vault.move(paths, destination.dir)).map(pair => pair.to);
      } else {
        if (!files.length) return;
        setStatus('Copying into vault…');
        made = await api.vault.importDropped(files, destination.dir);
      }
      if (owner !== generation) return;
      await refresh();
      if (made.length) tree.reveal(made[0]);
      setStatus(made.length ? `${internal ? 'Moved' : 'Added'} ${made.length} item${made.length === 1 ? '' : 's'}` : 'Already in this folder');
    } catch (error) { setStatus(plainError(error)); }
    finally { busy = false; panel.removeAttribute('aria-busy'); }
  });
  document.addEventListener('dragend', clear);
  window.addEventListener('blur', clear);
  const changed = () => { generation++; clear(); };
  window.addEventListener('integra:vault-leaving', changed);
  window.addEventListener('integra:vault-opened', changed);
}
