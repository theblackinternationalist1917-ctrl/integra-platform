/*
 * Right-click menus for News (plan 01 §5.7). An item's menu opens, keeps, passes on and hides; a source's menu
 * (in the list of sets) renames, checks, switches pictures, sets how often, mutes and removes. Labels are terse,
 * the first action is Open. "Add to quick note…" shows where quick notes exist (a vault that is not shared),
 * "Share to chat…" where chats do (a shared vault).
 */
import { menu } from './contextMenu.js';

/** The item menu, anchored at the event. `act` holds one function per entry; a missing one hides its entry. */
export function itemMenu(event, item, act) {
  menu(event.clientX, event.clientY, [
    { label: 'Open', run: () => act.open(item) },
    { label: 'Open in default browser', run: () => act.openOutside(item) },
    '-',
    { label: item.saved ? 'Unsave' : 'Save', run: () => act.toggleSaved(item) },
    { label: 'Save as note', run: () => act.saveNote(item) },
    { label: 'Copy link', run: () => act.copy(item) },
    ...(act.quickNote ? [{ label: 'Add to quick note…', run: () => act.quickNote(item, event) }] : []),
    ...(act.share ? [{ label: 'Share to chat…', run: () => act.share(item, event) }] : []),
    '-',
    { label: item.hidden ? 'Show' : 'Hide', run: () => act.toggleHidden(item) },
    item.pinned ? { label: 'Remove from set', run: () => act.removeSource(item) } : { label: 'Mute this source', run: () => act.mute(item) },
  ]);
}

/** A second menu at the same place: choose where (a chat, a quick note). `choices` are `[label, run]`. */
export function pickMenu(event, choices) {
  menu(event.clientX, event.clientY, choices.map(([label, run]) => ({ label, run })));
}

const EVERY = [['15m', 'Every 15 minutes'], ['30m', 'Every 30 minutes'], ['1h', 'Every hour'], ['6h', 'Every 6 hours'], ['1d', 'Once a day']];

/** The source menu, from a source's row in the list of sets. */
export function sourceMenu(event, source, { onRename, onCheckNow, onImages, onEvery, onMute, onRemove }) {
  menu(event.clientX, event.clientY, [
    { label: 'Rename…', run: onRename },
    { label: 'Check now', run: onCheckNow },
    { label: source.images ? 'Pictures off' : 'Pictures on', run: () => onImages(!source.images) },
    '-',
    ...EVERY.map(([value, label]) => ({ label, checked: (source.every || '30m') === value, run: () => onEvery(value) })),
    '-',
    { label: source.muted ? 'Unmute' : 'Mute', run: () => onMute(!source.muted) },
    { label: 'Remove from set', danger: true, run: onRemove },
  ]);
}
