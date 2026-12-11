import { el, icon } from './explorerItems.js';
import { bookmarkKey, openBookmark } from './bookmarks.js';
import { plainError } from './dom.js';
import { menu } from './contextMenu.js';

const openNote = id => openBookmark(bookmarkKey('quicknote', id));
const location = ({ lng, lat }) => [Number((((lng + 180) % 360 + 360) % 360 - 180).toFixed(6)), Number(lat.toFixed(6))];

export function atlasPins({ api, atlasMap, path, stage, focusMap, setStatus }) {
  const { lib, map } = atlasMap;
  const markers = new Map();
  const events = new AbortController();
  const popup = new lib.Popup({ className: 'atlas-popup atlas-pin-preview', closeButton: false, closeOnClick: false, focusAfterOpen: false, offset: 26, maxWidth: '260px' });
  let form = null, ticket = 0, shown = null;

  function preview(note) {
    shown = note.id;
    popup.setLngLat(note.pin.at).setText(note.text.slice(0, 360) + (note.text.length > 360 ? '…' : '')).addTo(map);
  }

  function closePreview() { popup.remove(); shown = null; }

  function render(notes) {
    const here = notes.filter(note => note.pin?.path === path && note.text.trim());
    const ids = new Set(here.map(note => note.id));
    for (const [id, entry] of markers) {
      if (ids.has(id)) continue;
      if (shown === id) closePreview();
      entry.marker.remove(); markers.delete(id);
    }
    for (const note of here) {
      const existing = markers.get(note.id);
      if (existing) {
        if (shown === note.id && existing.note.text !== note.text) preview(note);
        existing.note = note;
        existing.marker.getElement().setAttribute('aria-label', note.text.slice(0, 100));
        continue;
      }
      const button = el('button', 'atlas-pin');
      button.type = 'button'; button.setAttribute('aria-label', note.text.slice(0, 100));
      button.append(icon('pin'));
      const marker = new lib.Marker({ element: button, anchor: 'bottom' }).setLngLat(note.pin.at).addTo(map);
      const entry = { marker, note };
      markers.set(note.id, entry);
      const show = () => preview(entry.note);
      const leave = () => { if (shown === note.id) closePreview(); };
      button.addEventListener('mouseenter', show);
      button.addEventListener('focus', show);
      button.addEventListener('mouseleave', leave);
      button.addEventListener('blur', leave);
      button.addEventListener('click', event => { event.stopPropagation(); openNote(note.id); });
      button.addEventListener('dblclick', event => event.stopPropagation());
      button.addEventListener('contextmenu', event => {
        event.preventDefault(); event.stopPropagation();
        menu(event.clientX, event.clientY, [
          { label: 'Open in Quick Notes', run: () => openNote(note.id) },
          { label: 'Delete quick note', danger: true, run: async () => {
            try {
              await api.quickNotes.remove(note.id);
              window.dispatchEvent(new Event('integra:quick-notes-changed'));
            } catch (error) { setStatus(plainError(error)); }
          } },
        ]);
      });
    }
  }

  async function refresh() {
    const current = ++ticket;
    try {
      const { notes } = await api.quickNotes.list();
      if (current === ticket) render(notes);
    } catch (error) { if (current === ticket) setStatus(plainError(error)); }
  }

  function cancel() {
    if (!form) return false;
    form.remove(); form = null;
    return true;
  }

  function place(lngLat) {
    if (form) { form.querySelector('textarea').focus(); return; }
    closePreview();
    const at = location(lngLat);
    const composer = el('form', 'atlas-ask atlas-pin-form');
    const label = el('label', null, 'Quick note');
    const input = el('textarea'); input.rows = 4; input.maxLength = 20000; input.required = true;
    label.append(input);
    const actions = el('div', 'atlas-ask-actions');
    const discard = el('button', null, 'Cancel'); discard.type = 'button';
    const save = el('button', 'atlas-confirm', 'Pin note'); save.type = 'submit';
    actions.append(discard, save);
    composer.append(label, actions); stage.append(composer); form = composer;
    discard.addEventListener('click', () => { cancel(); focusMap(); });
    composer.addEventListener('submit', async event => {
      event.preventDefault();
      const note = input.value.trim();
      if (!note || save.disabled) return;
      save.disabled = true;
      try {
        const out = await api.quickNotes.save(null, note, { path, at });
        if (form !== composer) return;
        cancel();
        ++ticket; render(out.notes);
        await openNote(out.id);
      } catch (error) {
        if (form === composer) { setStatus(plainError(error)); save.disabled = false; }
      }
    });
    input.focus();
  }

  window.addEventListener('integra:quick-notes-changed', refresh, { signal: events.signal });
  return {
    refresh, cancel, place, closePreview,
    async reveal(id) {
      if (!markers.has(id)) await refresh();
      if (events.signal.aborted) return;
      const entry = markers.get(id);
      if (!entry) { setStatus('That quick note pin is no longer on this map'); return; }
      map.jumpTo({ center: entry.note.pin.at, zoom: Math.max(map.getZoom(), 5) });
      preview(entry.note);
    },
    destroy() {
      events.abort(); ++ticket;
      cancel(); closePreview();
      for (const { marker } of markers.values()) marker.remove();
    },
  };
}
