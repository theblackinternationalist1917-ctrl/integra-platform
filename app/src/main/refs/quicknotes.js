'use strict';
/* Quick notes (quickNotes.js): personal to the person and the vault, so one from another vault is 'elsewhere'. */
const first = (text) => text.split('\n').map((l) => l.trim()).find(Boolean) || 'Quick note';

function quickNotesResolver(notes) {
  const all = async () => (await notes.list()).notes;
  return {
    async resolve(ref) {
      const note = (await all().catch(() => [])).find((n) => n.id === ref.id);
      if (!note) return { access: 'missing', glyph: 'quicknote' };
      const lines = note.text.split('\n').map((l) => l.trim()).filter(Boolean);
      return { access: 'ok', glyph: 'quicknote', title: first(note.text).replace(/^#+\s*/, '').slice(0, 120), where: 'Quick notes', excerpt: (lines[1] || '').slice(0, 160) };
    },
    open: (ref) => ({ view: 'quicknotes', args: { note: ref.id } }),
    async search(query) {
      const q = query.toLowerCase();
      return (await all().catch(() => [])).filter((n) => !q || n.text.toLowerCase().includes(q)).slice(0, 20)
        .map((n) => ({ ref: `integra://open/quicknote/${n.id}`, title: first(n.text).replace(/^#+\s*/, '').slice(0, 120), where: 'Quick notes' }));
    },
  };
}
module.exports = { quickNotesResolver };
