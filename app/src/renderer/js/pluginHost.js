/*
 * The plugin host (window side). Loads each enabled plugin's styles and ES module from the
 * `integra-plugin:` protocol and hands it a small `api`. Everything a plugin adds to the window
 * goes through that api, and is taken away again when the plugin is switched off.
 *
 * ui.statusButton puts a quiet icon in the status bar; ui.dock mounts an element in a floating
 * layer; ui.toast shows a line in the header's status text. Icons are built from SVG path data,
 * never from markup.
 */
const SVG = 'http://www.w3.org/2000/svg';

export function icon(d, size = 15) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', size); svg.setAttribute('height', size);
  svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true');
  for (const part of [].concat(d)) { const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', part); svg.append(p); }
  return svg;
}

export function pluginHost({ api, slot, layer, getNote, highlight, setStatus }) {
  const plugins = api.plugins;
  const live = new Map(); // id → { module, nodes: Set<Element>, offs: Set<fn> }
  const noteListeners = new Set();
  const eventListeners = new Map(); // id → Set<fn>
  const prefKey = (id, key) => `plugin:${id}:${key}`;

  const makeApi = (id, entry) => ({
    id,
    invoke: (channel, ...args) => plugins.invoke(id, channel, ...args),
    onEvent: fn => { const set = eventListeners.get(id) || new Set(); set.add(fn); eventListeners.set(id, set); const off = () => set.delete(fn); entry.offs.add(off); return off; },
    note: {
      current: () => getNote(),
      highlight: range => highlight?.(range),
      onChange: fn => { noteListeners.add(fn); const off = () => noteListeners.delete(fn); entry.offs.add(off); return off; },
    },
    prefs: {
      get: (key, fallback) => { try { const v = localStorage.getItem(prefKey(id, key)); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
      set: (key, value) => { try { localStorage.setItem(prefKey(id, key), JSON.stringify(value)); } catch { /* storage may be unavailable */ } },
    },
    ui: {
      icon,
      toast: text => setStatus?.(String(text)),
      statusButton({ label, title, path, onClick, pressed = false }) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'plugin-button'; b.dataset.plugin = id;
        b.title = title || label || ''; b.setAttribute('aria-label', title || label || id); b.setAttribute('aria-pressed', String(pressed));
        const draw = d => b.replaceChildren(icon(d));
        draw(path); b.addEventListener('click', () => onClick?.(b));
        slot.append(b); entry.nodes.add(b);
        return { element: b, setPath: draw, setPressed: v => b.setAttribute('aria-pressed', String(!!v)), setTitle: t => { b.title = t; b.setAttribute('aria-label', t); },
          setHidden: v => { b.hidden = !!v; }, remove: () => { b.remove(); entry.nodes.delete(b); } };
      },
      /** A button in the note's toolbar, beside the reading-view toggle (the status bar if the toolbar is absent). */
      noteButton({ title, path, onClick, pressed = false }) {
        const end = document.querySelector('#toolbar-host .tb-end');
        if (!end) return this.statusButton({ title, path, onClick, pressed });
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'tb-button tb-plugin'; b.dataset.plugin = id; b.title = title; b.setAttribute('aria-label', title); b.setAttribute('aria-pressed', String(pressed));
        b.append(icon(path, 18)); b.addEventListener('mousedown', e => e.preventDefault()); b.addEventListener('click', () => onClick?.(b));
        end.insertBefore(b, end.querySelector('.tb-read')); entry.nodes.add(b);
        return { element: b, setPressed: v => b.setAttribute('aria-pressed', String(!!v)), setTitle: t => { b.title = t; b.setAttribute('aria-label', t); },
          placeInReader(on) {
            const reader = on && document.getElementById('web-reader-controls');
            if (reader) reader.append(b);
            else if (b.parentElement !== end) end.insertBefore(b, end.querySelector('.tb-read'));
          }, remove: () => { b.remove(); entry.nodes.delete(b); } };
      },
      dock(element) { element.dataset.plugin = id; layer.append(element); entry.nodes.add(element); return () => { element.remove(); entry.nodes.delete(element); }; },
    },
  });

  async function load({ id, renderer, styles }) {
    if (live.has(id)) return;
    const entry = { module: null, nodes: new Set(), offs: new Set() };
    live.set(id, entry);
    for (const href of styles || []) {
      const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = `integra-plugin://${id}/${href}`; link.dataset.plugin = id;
      document.head.append(link); entry.nodes.add(link);
    }
    if (!renderer) return;
    try {
      entry.module = await import(`integra-plugin://${id}/${renderer}`);
      await entry.module.activate?.(makeApi(id, entry));
    } catch (error) { setStatus?.(`Plugin ${id}: ${error.message}`); }
  }

  async function unload(id) {
    const entry = live.get(id); if (!entry) return;
    live.delete(id);
    try { await entry.module?.deactivate?.(); } catch { /* a plugin's cleanup must not stop the rest */ }
    for (const off of entry.offs) off();
    for (const node of entry.nodes) node.remove();
    eventListeners.delete(id);
  }

  const offEvents = plugins.onEvent((id, event, payload) => { for (const fn of eventListeners.get(id) || []) fn(event, payload); });

  return {
    async start() { const { renderers } = await plugins.list(); for (const r of renderers) await load(r); },
    /** After a switch in Settings: load what is now on, unload what is off. */
    async sync(renderers) {
      const keep = new Set(renderers.map(r => r.id));
      for (const id of [...live.keys()]) if (!keep.has(id)) await unload(id);
      for (const r of renderers) await load(r);
    },
    noteChanged: note => { for (const fn of noteListeners) { try { fn(note); } catch { /* one plugin's listener */ } } },
    destroy() { offEvents(); for (const id of [...live.keys()]) unload(id); },
  };
}
