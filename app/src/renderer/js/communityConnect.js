/*
 * The Connect menu (plan 03 §5.2, C7): the `+` in the People column's header. Codes go to the clipboard from
 * main, never shown in the window, exactly as the Share panel does today. Stage 1 wires the codes that exist:
 * the vault invite, group invites and a contact code.
 */
import { menu } from './contextMenu.js';
import { joinVault } from './joinVault.js';
import { plainError as clean } from './dom.js';


/** The invite-to-a-group submenu, one entry per group. */
function groupMenu(x, y, groups, api, setStatus) {
  menu(x, y, groups.map((g) => ({
    label: g.name,
    run: async () => {
      try { await api.collab.groupInvite([g.id]); setStatus(`An invite code for ${g.name} is on your clipboard`); }
      catch (error) { setStatus(clean(error)); }
    },
  })));
}

/** The Connect menu at the `+` button. */
export function connectMenu(anchor, { api, groups = [], setStatus }) {
  const r = anchor.getBoundingClientRect();
  menu(r.left, r.bottom + 4, [
    { label: 'Invite to this vault', run: async () => { try { await api.collab.invite(); setStatus('An invite code is on your clipboard'); } catch (error) { setStatus(clean(error)); } } },
    { label: 'Join with a code…', run: () => joinVault(api, anchor) },
    ...(groups.length
      ? [{ label: 'Invite to a group…', run: () => groupMenu(r.left, r.bottom + 4, groups, api, setStatus) }]
      : []),
    { label: 'Make a contact code', run: async () => { try { await api.collab.contactCode(); setStatus('A contact code is on your clipboard'); } catch (error) { setStatus(clean(error)); } } },
  ]);
}
