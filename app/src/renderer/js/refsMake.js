/*
 * Making references (plan 07, section 5.4): "Add to quick note…" lists the five notes touched most
 * recently, then a new one, and puts the reference in as a row — a list item of its own, which
 * quickNotesView.js draws as glyph, title, place and excerpt. The note is saved at once.
 */
import { menu } from './contextMenu.js';
import { wikilink } from './refsLinks.js';

export { wikilink };

const MAX = 20000; // a quick note's cap (quickNotes.js)
const first = (text) => (text.split('\n').find((l) => l.trim()) || 'Quick note').replace(/^#+\s*/, '').slice(0, 40);

/** Menu at (x, y): `lines` (reference texts) added to a chosen quick note, or to a new one. */
export async function addToQuickNote({ api, setStatus }, lines, x, y) {
  const rows = lines.map((l) => `- ${l}`).join('\n');
  const state = await api.quickNotes.list().catch(() => ({ notes: [] }));
  const recent = [...state.notes].sort((a, b) => b.updated - a.updated).slice(0, 5);
  const put = async (note) => {
    const text = note ? `${note.text.replace(/\s+$/, '')}\n${rows}` : rows;
    if (text.length > MAX) { setStatus('That quick note is full'); return; }
    try {
      await api.quickNotes.save(note?.id || null, text);
      if (note?.pin) window.dispatchEvent(new Event('integra:quick-notes-changed'));
      setStatus('Added to quick note');
    } catch (e) { setStatus(String(e?.message || e)); }
  };
  menu(x, y, [...recent.map((n) => ({ label: first(n.text), run: () => put(n) })), ...(recent.length ? ['-'] : []), { label: 'New quick note', run: () => put(null) }]);
}
