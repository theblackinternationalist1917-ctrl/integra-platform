/*
 * The Share panel, under the title bar's Share button.
 *
 * Not shared yet: what sharing means, your name, and Share… (main asks for confirmation in a
 * native dialog, saying how many files that exposes). Shared: the connection, the members (your
 * own row holds your name and picture; the creator's menu on the others appoints and removes),
 * the permissions, and Leave. Everything a member wrote (names) is set as text; colours come from
 * Integra's own palette; pictures are drawn only as images (faces.js).
 */
import { colorOf } from './presenceState.js';
import { MAC } from './platform.js';
import { faceNode, chooseFace } from './faces.js';
import { drawLock, drawPermissions, memberEntries, section, copyTag } from './sharePermissions.js'; import { drawRecovery } from './shareRecovery.js';
import { plainError as plain } from './dom.js';
import { centreViews } from './centreViews.js';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

function ago(time) {
  if (!time) return 'not seen yet';
  const minutes = Math.round((Date.now() - time) / 60000);
  if (minutes < 2) return 'seen just now';
  if (minutes < 60) return `seen ${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `seen ${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return `seen ${days} day${days === 1 ? '' : 's'} ago`;
}

/** The sentence under the vault's name: is anyone here, and can this computer reach anyone. */
export function connectionLine(vault) {
  if (vault.paused) return { tone: 'warning', text: vault.paused };
  if (vault.connected && vault.permissionsReady === false) return { tone: 'warning', text: 'Connected — verifying shared-vault permissions before editing' };
  if (vault.connected) return { tone: 'live', text: `Connected to ${vault.connected} ${vault.connected === 1 ? 'member' : 'members'}` };
  if (!vault.online) return { tone: 'quiet', text: 'Offline — changes sync when you’re back online' };
  return { tone: 'quiet', text: 'No one else online — changes sync when someone opens Integra' };
}

export function sharePanel({ api, collab, anchor, setStatus, onRemove }) {
  const root = el('div', 'share-panel');
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', 'Social');
  root.hidden = true;
  document.body.append(root);
  let open = false;
  let shownShared = false;
  let view = 'menu';

  const close = () => { open = false; view = 'menu'; root.hidden = true; anchor.setAttribute('aria-expanded', 'false'); };
  const onKey = (event) => { if (open && event.key === 'Escape') { event.stopPropagation(); close(); anchor.focus(); } };
  // A right-click menu opened from the panel (your picture's) is part of it while it shows.
  const onPointer = (event) => { if (open && !root.contains(event.target) && !anchor.contains(event.target) && !event.target.closest?.('.ex-menu')) close(); };
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('pointerdown', onPointer, true);

  /** You: your picture, then your name. A click on the picture chooses one; right-click, choose or remove. */
  function nameField(state, label = 'Me') {
    const wrap = el('div', 'share-field');
    const input = el('input');
    input.type = 'text';
    input.maxLength = 40;
    input.placeholder = 'How others will see you';
    input.value = state.alias || '';
    input.spellcheck = false;
    input.setAttribute('aria-label', 'Your name');
    const row = el('div', 'share-identity');
    row.append(faceButton(state), input);
    wrap.append(el('span', null, label), row);
    return { wrap, input };
  }

  function faceButton(state) {
    const button = el('button', 'share-face');
    button.type = 'button';
    button.title = state.face ? 'Change your picture' : 'Choose your picture';
    button.setAttribute('aria-label', button.title);
    button.append(faceNode({ face: state.face, name: state.alias, color: colorOf(state.color) }));
    const set = async (face, done) => {
      try { await api.collab.setFace(face); setStatus(done); await collab.refresh(); draw(); }
      catch (error) { setStatus(plain(error)); }
    };
    const choose = async () => {
      try { const face = await chooseFace(); if (face) await set(face, 'Picture changed'); }
      catch (error) { setStatus(plain(error)); }
    };
    button.addEventListener('click', choose);
    button.addEventListener('contextmenu', async (event) => {
      event.preventDefault();
      const { menu } = await import('./explorerActions.js'); // when first wanted: it listens on the window as it loads
      menu(event.clientX, event.clientY, [{ label: 'Choose a picture…', run: choose },
        ...(state.face ? ['-', { label: 'Remove picture', danger: true, run: () => set('', 'Picture removed') }] : [])]);
    });
    return button;
  }

  function drawUnshared(state) {
    root.append(el('h2', null, 'Create a network workspace'));
    root.append(el('p', null, 'Share this vault’s notes through a network. Members can edit together and access its resources from their own vaults.'));
    const { wrap, input } = nameField(state);
    const go = el('button', 'share-primary', 'Share…');
    const note = el('p', 'share-error');
    go.addEventListener('click', async () => {
      if (!input.value.trim()) { note.textContent = 'Choose a name others will see'; input.focus(); return; }
      go.disabled = true;
      try {
        await api.collab.share(input.value); // the code goes to the clipboard from the main process
        await collab.refresh();
        const left = collab.state?.vault?.notSharedCount || 0;
        setStatus(left ? `Shared — an invite code is on your clipboard. ${left} file${left === 1 ? '' : 's'} could not be shared; the Share panel says why`
          : 'Shared — an invite code is on your clipboard');
      } catch (error) { note.textContent = plain(error); }
      go.disabled = false;
    });
    root.append(wrap, go, note);
    root.append(el('p', 'share-small', 'No accounts, and no server: members’ computers connect to each other directly, so changes travel while two of you have Integra open. Members can see each other’s IP address.'));
  }

  /**
   * One row per person: the devices that joined with one invite link (the creator's own are
   * one person too). Different names on one link are all shown, so a second device calling
   * itself someone else stands out.
   */
  function people(members) {
    const groups = new Map();
    for (const m of members) {
      const key = m.creator ? 'creator' : m.invite || m.device;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(m);
    }
    return [...groups.values()].map((group) => {
      const first = [...group].sort((a, b) => (b.you - a.you) || (b.online - a.online) || (b.lastSeen - a.lastSeen))[0];
      return {
        ...first, group, you: group.some((m) => m.you), online: group.some((m) => m.online),
        lastSeen: Math.max(...group.map((m) => m.lastSeen)), devices: group.length, names: [...new Set(group.map((m) => m.alias))],
        administrator: group.some(m => m.administrator),
        face: (group.find((m) => m.you && m.face) || group.find((m) => m.face))?.face || '',
      };
    }).sort((a, b) => (b.you - a.you) || (b.online - a.online) || a.alias.localeCompare(b.alias));
  }

  /**
   * Files in this folder the vault is not sharing, and why — a name too long, a file too large, a
   * read-only file moved… They are never removed to make sharing work: they stay as they are, on
   * this computer only, and are listed here so their owner can rename or move them if they wish.
   */
  function drawNotShared(vault) {
    const count = vault.notSharedCount || 0;
    if (!count) return;
    const note = el('details', 'share-not-shared');
    note.append(el('summary', 'share-error', `${count} file${count === 1 ? ' is' : 's are'} not shared — left untouched, on this computer only`));
    const list = el('ul', 'share-not-shared-list');
    for (const file of vault.notShared || []) {
      const item = el('li');
      item.append(el('span', 'share-name', file.path), el('span', 'share-small', file.reason));
      list.append(item);
    }
    if (count > (vault.notShared || []).length) list.append(el('li', 'share-small', `…and ${count - vault.notShared.length} more`));
    note.append(list);
    root.append(note);
  }

  /**
   * Edits this computer kept aside rather than lose — an outside edit to a read-only file, offline
   * edits a permission change overtook, typing that could not be sent. Listed so they can be found:
   * each can be saved as a copy, to compare with the note and merge by hand.
   */
  function drawSetAside(vault) {
    const count = vault.setAsideCount || 0;
    if (!count) return;
    const note = el('details', 'share-not-shared');
    note.append(el('summary', 'share-error', `${count} edit${count === 1 ? ' was' : 's were'} kept aside on this computer — save a copy to merge by hand`));
    const list = el('ul', 'share-not-shared-list');
    for (const kept of vault.setAside || []) {
      const item = el('li'), save = el('button', 'share-small-button', 'Save a copy…');
      save.addEventListener('click', async () => {
        try { const done = await api.collab.saveSetAside(kept.id); if (done) setStatus(`Saved ${done.name}`); }
        catch (error) { setStatus(plain(error)); }
      });
      item.append(el('span', 'share-name', kept.path), el('span', 'share-small', `${kept.reason}${kept.time ? ` · ${new Date(kept.time).toLocaleString()}` : ''}`), save);
      list.append(item);
    }
    if (count > (vault.setAside || []).length) list.append(el('li', 'share-small', `…and ${count - vault.setAside.length} more`));
    note.append(list);
    root.append(note);
  }

  /**
   * Resync, beside the connection line, for a member out of step (a key change missed them) or
   * reaching no one: it reconnects and compares every note again. Not offered to someone removed —
   * nothing would come.
   */
  function resyncButton(vault) {
    if (!vault.open || vault.removed || (!vault.stale && vault.connected && vault.permissionsReady !== false)) return null;
    const button = el('button', `share-link${vault.stale ? ' is-urgent' : ''}`, 'Resync now');
    button.addEventListener('click', async () => {
      button.disabled = true;
      button.textContent = 'Reconnecting…';
      try { await api.collab.resync(); setStatus('Reconnecting to the vault’s members — it catches up as soon as one is online'); }
      catch (error) { setStatus(plain(error)); }
      finally { await collab.refresh(); draw(); }
    });
    return button;
  }

  /** Your own row: your picture (a click chooses one) and your name, edited where it is shown. */
  function yourName(state) {
    const input = el('input', 'share-name-input');
    input.type = 'text';
    input.maxLength = 40;
    input.placeholder = 'Your name';
    input.value = state.alias || '';
    input.spellcheck = false;
    input.title = 'Your name — how others see you';
    input.setAttribute('aria-label', 'Your name');
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') input.blur(); });
    input.addEventListener('change', async () => {
      try { await api.collab.setAlias(input.value); setStatus('Name changed'); await collab.refresh(); }
      catch (error) { setStatus(plain(error)); input.value = state.alias || ''; }
    });
    return input;
  }

  function drawMembers(state) {
    const vault = state.vault;
    let invite = null;
    if (vault.isCreator) {
      invite = el('button', 'share-link', 'Copy invite code');
      invite.title = 'Each code is one person’s: make a new one for each person, and send it only to them';
      invite.addEventListener('click', async () => {
        try {
          await api.collab.invite();
          invite.textContent = 'Copied';
          setStatus('Invite code copied — it is for one person, so send it only to them');
          setTimeout(() => { invite.textContent = 'Copy invite code'; }, 1600);
        } catch (error) { setStatus(plain(error)); }
      });
    }
    const list = section(root, 'Members', invite);
    let named = false;
    for (const member of people(vault.members)) {
      const row = el('div', `share-member${member.online && !member.you ? ' is-online' : ''}`);
      const color = colorOf(member.color);
      const avatar = member.you ? faceButton(state) : el('span', 'share-avatar');
      if (!member.you) avatar.append(faceNode({ face: member.face, name: member.alias, color }));
      const who = el('span', 'share-who');
      if (member.you) { who.append(yourName(state)); named = true; }
      else who.append(el('span', 'share-name', member.alias));
      const devices = member.devices > 1 ? `${member.devices} devices${member.names.length > 1 ? ` (${member.names.join(', ')})` : ''}` : '';
      const presence = member.you ? 'you' : member.online ? 'online' : ago(member.lastSeen);
      who.append(el('span', 'share-tag', [presence, devices, copyTag(member.replica)].filter(Boolean).join(' · ')));
      const role = member.creator ? 'Creator' : member.administrator ? 'Admin' : 'Member';
      row.append(avatar, who);
      if ((vault.isCreator || vault.canManageMembers) && !member.creator && !member.you) {
        const button = el('button', 'share-role', role);
        button.setAttribute('aria-haspopup', 'menu');
        button.setAttribute('aria-label', `${member.alias}: ${role}. Change role or remove`);
        const open = async (x, y) => {
          const { menu } = await import('./explorerActions.js'); // when first wanted: it listens on the window as it loads
          menu(x, y, memberEntries(member, { api, collab, vault, setStatus, onRemove }));
        };
        button.addEventListener('click', () => { const box = button.getBoundingClientRect(); open(box.left, box.bottom + 4); });
        row.addEventListener('contextmenu', (event) => { event.preventDefault(); open(event.clientX, event.clientY); });
        row.append(button);
      } else if (role !== 'Member') row.append(el('span', 'share-value', role));
      list.append(row);
    }
    return named;
  }

  function drawShared(state) {
    const vault = state.vault;
    root.append(el('h2', null, vault.name));
    const line = connectionLine(vault);
    const status = el('div', `share-status is-${line.tone}`);
    status.append(el('span', null, line.text));
    const resync = resyncButton(vault);
    if (resync) status.append(resync);
    root.append(status);
    if (vault.problem) root.append(el('p', 'share-error', vault.problem));
    if (vault.materializationReady === false && vault.materializationProblems?.length) {
      const waiting = el('details', 'share-error');
      waiting.append(el('summary', null, 'Some shared files are waiting to sync on this device'));
      for (const problem of vault.materializationProblems) waiting.append(el('p', null, `${problem.path || 'Shared layout'}: ${problem.reason}`));
      root.append(waiting);
    }
    if (vault.renamedPaths?.length) {
      const renamed = el('details', 'share-note'); renamed.append(el('summary', null, 'Renamed for sharing'));
      for (const item of vault.renamedPaths) renamed.append(el('p', null, `${item.original} → ${item.path}`));
      root.append(renamed);
    }
    drawNotShared(vault);
    drawSetAside(vault);

    let named = false;
    if (vault.open) {
      drawLock(root, { api, collab, vault, setStatus });
      named = drawMembers(state);
      drawPermissions(root, { api, collab, vault, setStatus }); drawRecovery(root, { api, collab, vault, setStatus });
    } else {
      /*
       * The vault is not running on this computer, so nothing about it can be read: not its members, not
       * who administers it, not what is protected. The claims this panel used to make in that state
       * — no members, "only the person who created this vault can invite people", a lock nobody can
       * lift — were not empty answers, they were wrong ones, and worst for the person who did create
       * the vault, who is told they are not its creator by an app that could not read the key that
       * says so. What is true is already said above: why it is not running. The vault is untouched.
       */
      root.append(el('p', 'share-small', 'This vault is not running on this computer, so its members and permissions can’t be read. Nothing about it has changed.'));
      if (vault.restartRequired) root.append(el('p', 'share-small', MAC ? 'macOS could not give Integra access to its saved keys. Restart and approve the “Integra Safe Storage” Keychain prompt to try again.' : 'Integra could not read its saved keys from the system key store. Restart Integra to try again.'));
      const retry = el('button', 'share-primary', vault.restartRequired ? 'Restart Integra and try again' : 'Try again');
      retry.addEventListener('click', async () => {
        retry.disabled = true;
        retry.textContent = 'Trying…';
        try { await api.collab.resume(); }
        catch (error) { setStatus(plain(error)); }
        finally { await collab.refresh(); draw(); }
      });
      root.append(retry);
    }

    // Your name lives in your member row; with no row to hold it (members unreadable), it stands alone.
    if (!named) {
      const { wrap, input } = nameField(state);
      input.addEventListener('change', async () => {
        try { await api.collab.setAlias(input.value); setStatus('Name changed'); await collab.refresh(); }
        catch (error) { setStatus(plain(error)); input.value = state.alias || ''; }
      });
      root.append(wrap);
    }

    const leave = el('button', 'share-leave', 'Leave workspace');
    leave.addEventListener('click', async () => {
      try { await collab.flush(); await api.collab.leave(); setStatus('Left the network workspace; the notes stay here'); await collab.refresh(); }
      catch (error) { if (!/cancelled/.test(plain(error))) setStatus(plain(error)); }
    });
    root.append(leave);
  }

  function draw() {
    root.replaceChildren();
    const state = collab.state;
    if (!state) return;
    shownShared = Boolean(state.vault);
    root.classList.toggle('is-menu', view === 'menu');
    if (view === 'menu') {
      const share = el('button', 'social-action', state.vault ? 'Manage sharing' : 'Create network from this vault');
      share.type = 'button'; share.dataset.action = 'share';
      share.addEventListener('click', () => { view = 'share'; draw(); root.querySelector('.share-field input, .share-primary, .share-panel button:not(.social-back)')?.focus(); });
      const networks = el('button', 'social-action', 'Networks');
      networks.type = 'button'; networks.dataset.action = 'networks';
      networks.addEventListener('click', () => { close(); centreViews.open('networks').catch(e => setStatus(plain(e))); });
      root.append(share, networks);
    } else {
      const back = el('button', 'social-back', '‹ Social'); back.type = 'button';
      back.setAttribute('aria-label', 'Back to Social');
      back.addEventListener('click', () => { view = 'menu'; draw(); root.querySelector('button')?.focus(); });
      root.append(back);
      if (state.vault) drawShared(state);
      else drawUnshared(state);
    }
    position();
  }

  function position() {
    if (!open) return;
    const box = anchor.getBoundingClientRect();
    const top = Math.max(8, Math.min(Math.round(box.bottom + 6), window.innerHeight - 168));
    root.style.top = `${top}px`;
    root.style.maxHeight = `${Math.max(0, window.innerHeight - top - 8)}px`;
    root.style.right = `${Math.min(Math.max(8, Math.round(window.innerWidth - box.right)), Math.max(8, window.innerWidth - root.offsetWidth - 8))}px`;
  }
  window.addEventListener('resize', position);

  anchor.addEventListener('click', async () => {
    if (open) { close(); return; }
    await collab.refresh();
    open = true;
    root.hidden = false;
    anchor.setAttribute('aria-expanded', 'true');
    draw();
    root.querySelector('button, input')?.focus();
  });

  return {
    /** Redraw if showing (members came online, a name changed). */
    refresh() { if (open && (shownShared !== Boolean(collab.state?.vault) || !(document.activeElement?.type === 'text' && root.contains(document.activeElement)))) draw(); },
    close,
  };
}
