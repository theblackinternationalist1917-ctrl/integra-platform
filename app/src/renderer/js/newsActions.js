/*
 * What an item's menu does (plan 01 §5.7, §5.10): keep it as a note in the vault, add it to a quick note, or share
 * it to a chat. Shared and quick-note targets are read when the menu opens, so the menu shows only what this vault
 * has: chats in a shared vault, quick notes in one that is not.
 */
import { pickMenu } from './newsMenus.js';
import { plainError } from './dom.js';

/** A news item as one line of Markdown: the headline as its link, then the source. */
export const itemLine = (item) => `[${String(item.title || item.link).replace(/[[\]]/g, '')}](${item.link})${item.sourceTitle ? ` · ${item.sourceTitle}` : ''}`;

/** The vault's chats this person can post to: Everyone, then the groups they are in. Null when not shared. */
async function chats(api) {
  const state = await api.collab?.groups?.().catch(() => null);
  if (!state || state.blocked) return null;
  return [['Everyone', ''], ...state.groups.filter((g) => !state.person || g.people.includes(state.person)).map((g) => [g.name, g.id])];
}

/** `act` entries for itemMenu that depend on the vault: saveNote always; share or quickNote as the vault allows. */
export async function vaultActions({ api, setStatus, onSaved }) {
  const say = (e) => setStatus(plainError(e));
  const act = {
    async saveNote(item) {
      try {
        const done = await api.news.saveNote({ item: { id: item.id, title: item.title, link: item.link, sourceTitle: item.sourceTitle, published: item.published, summaryText: item.summaryText } });
        setStatus(done.existed ? `Already saved: ${done.path}` : done.full ? `Saved to ${done.path}` : `Saved the summary to ${done.path} (the page could not be read)`);
        onSaved(item);
      } catch (e) { say(e); }
    },
  };
  const targets = await chats(api);
  if (targets) {
    act.share = (item, event) => pickMenu(event, targets.map(([name, channel]) => [name, async () => {
      try { await api.collab.say(itemLine(item), channel); setStatus(`Shared to ${name}`); } catch (e) { say(e); }
    }]));
  } else if (api.quickNotes) {
    act.quickNote = async (item, event) => {
      const state = await api.quickNotes.list().catch(() => null);
      if (!state) return;
      const first = (text) => text.split('\n').find((l) => l.trim())?.trim().slice(0, 48) || 'Untitled';
      const add = (note) => async () => {
        try { await api.quickNotes.save(note?.id || null, note ? `${note.text.trimEnd()}\n\n${itemLine(item)}` : itemLine(item)); setStatus('Added to quick note'); } catch (e) { say(e); }
      };
      pickMenu(event, [...state.notes.slice(0, 12).map((n) => [first(n.text), add(n)]), ['New quick note', add(null)]]);
    };
  }
  return act;
}
