/*
 * Local models, in Settings → AI and Auto's setup: popular open models Integra can download and
 * run on this computer (main/localModels.js). One click downloads (with progress, and Cancel), one uses,
 * one removes (a second click confirms, naming the space it frees). Downloads and imports
 * activate llama.cpp.
 */
import { plainError } from './dom.js';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};
/** A size as Finder and Hugging Face give it (1 GB = 10^9 bytes); small amounts in MB. */
const gb = (bytes) => (bytes < 1e8 ? `${Math.max(1, Math.round(bytes / 1e6))} MB` : `${(bytes / 1e9).toFixed(1)} GB`);
const button = (text, run, className = '') => {
  const b = el('button', className, text);
  b.type = 'button';
  b.addEventListener('click', run);
  return b;
};

/** `api.models`: {list, download, cancel, remove, onProgress}. `use(id)` makes a downloaded model the
    one Integra runs, and saves (called by itself when a download finishes: plug and play);
    `removed(id)` after one is deleted; `inUse(id)` checks whether it is selected. */
export function localModelsSection(api, { use, removed, inUse }) {
  const box = el('div', 'assistant-keys local-models');
  const machine = el('small', 'local-machine');
  const importStatus = el('small', 'local-status');
  const importBar = el('div', 'local-actions');
  if (api?.models?.import) {
    importBar.append(button('Install local .gguf...', async () => {
      importStatus.textContent = '';
      try {
        const res = await api.models.import();
        if (res?.cancelled) return;
        await refresh();
        if (res?.id) await use(res.id);
        importStatus.textContent = 'Installed and now in use.';
      } catch (e) { importStatus.textContent = plainError(e); }
    }), importStatus);
  }
  const list = el('div', 'local-list');
  box.append(el('p', null, 'Run inference on this device without an API key. Downloaded models are used '
      + 'automatically. Larger models require more memory and processing time.'),
    machine, importBar, list);
  if (!api?.models) { machine.textContent = 'Unavailable on this device.'; return { element: box, refresh() {}, names: () => ({}) }; }

  let state = { models: [] };
  const progress = new Map();       // id → bytes received, while downloading
  const armed = new Set();          // ids whose Remove is waiting for its second click
  const said = new Map();           // id → the last thing to tell the person about it (an error, "Stopped")
  const stop = api.models.onProgress(({ id, received }) => { progress.set(id, received); draw(); });

  async function refresh() {
    try { state = await api.models.list(); } catch (e) { machine.textContent = e.message; return; }
    draw();
  }

  function draw() {
    const { memory, free, arch } = state;
    machine.textContent = memory ? `This computer: ${memory} GB of memory${free != null ? ` · ${gb(free)} free on disk` : ''}`
      + (arch === 'x64' && globalThis.integra?.platform === 'darwin' ? ' · an Intel Mac, where local models run much more slowly' : '') : '';
    list.replaceChildren(...state.models.map(row));
  }

  function row(m) {
    const item = el('div', `local-model is-${m.state}`);
    const head = el('div', 'local-head');
    head.append(el('strong', null, m.name), el('span', 'local-meta', `${m.maker} · ${gb(m.bytes)} · ${m.licence}`));
    const about = el('p', 'local-about', m.about);
    const fit = el('small', `local-fit${m.suits ? '' : ' is-short'}`,
      m.suits ? `Suits this computer (needs ${m.memory} GB of memory).` : `Needs about ${m.memory} GB of memory; this computer has ${state.memory} GB, so it may be slow or not run.`);
    const actions = el('div', 'local-actions');
    const status = el('small', 'local-status', said.get(m.id) || '');
    if (m.state === 'downloading' || progress.has(m.id) && m.state !== 'installed') {
      const got = progress.get(m.id) ?? m.received;
      const bar = el('progress'); bar.max = m.bytes; bar.value = got;
      status.textContent = `Downloading… ${gb(got)} of ${gb(m.bytes)}`;
      actions.append(bar, button('Cancel', () => api.models.cancel(m.id)));
    } else if (m.state === 'installed') {
      const current = inUse(m.id);
      const activate = async () => {
        try { await use(m.id); said.delete(m.id); } catch (e) { said.set(m.id, plainError(e)); }
        draw();
      };
      if (current) actions.append(el('span', 'local-inuse', 'In use'));
      else actions.append(button('Use', activate, 'is-primary'));
      actions.append(button(armed.has(m.id) ? `Click again to remove (frees ${gb(m.bytes)})` : 'Remove', async () => {
          if (!armed.has(m.id)) { armed.add(m.id); draw(); return; }
          armed.delete(m.id);
          try { await api.models.remove(m.id); said.delete(m.id); await removed(m.id); } catch (e) { said.set(m.id, e.message); }
          await refresh();
        }, 'is-danger'));
    } else {
      actions.append(button(m.state === 'partial' ? `Resume download (${gb(m.bytes - m.received)} left)` : `Download ${gb(m.bytes)}`, async () => {
        said.delete(m.id); progress.set(m.id, m.received || 0); draw();
        try {
          const result = await api.models.download(m.id);
          if (result?.cancelled) said.set(m.id, 'Stopped. Resume any time.');
          else { progress.delete(m.id); await refresh(); await use(m.id); said.delete(m.id); }
        } catch (e) { said.set(m.id, plainError(e)); }
        progress.delete(m.id);
        await refresh();
      }));
      if (m.state === 'partial') actions.append(button('Remove', async () => { await api.models.remove(m.id); await refresh(); }, 'is-danger'));
    }
    item.append(head, about, fit, actions, status);
    return item;
  }

  refresh();
  return { element: box, refresh, stop, names: () => Object.fromEntries(state.models.map((m) => [m.id, m.name])),
    installed: () => state.models.filter((m) => m.state === 'installed') };
}
