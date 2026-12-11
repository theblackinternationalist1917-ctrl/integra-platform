/*
 * Notes and folders attached to the next question, as chips above the prompt: chosen in the
 * system file picker from the + (attachChoices.js in main), searched by typing @
 * (attachPicker.js), or dragged from the file tree (or the explorer) onto the assistant panel.
 * Read by the assistant before it answers.
 *
 * The + is a two-line menu: attach notes, or research. Research is a mode of the next message
 * (assistantResearch.js): a chip says it is on, the message becomes the research objective and the
 * attachments become the notes it reads.
 *
 * The engine already reads notes through its own tools, cited and checked like any other
 * evidence, so an attachment is an instruction to read, not text pasted into the prompt: the
 * request names the notes (and folders, whose notes it lists first) and the model opens them.
 * What you typed is what the chat shows, with the attachments listed under it.
 */

import { el, gicon, carriesPaths, PATHS } from './goalsKit.js';
import { icon } from './explorerItems.js';
import { attachPicker } from './attachPicker.js';
import { attachKernelPlusMenu } from './kernelScopeBar.js';

const NOTE = /\.(md|markdown|pdf)$/i;
const LIMIT = 12;
const label = (item) => item.path.split('/').pop().replace(NOTE, '');
const mark = (item) => (item.folder ? icon('folder', 'g-icon') : gicon('note'));

/** The request as the engine gets it: the attachments named, then the question. */
export function withAttachments(message, items) {
  const notes = items.filter((i) => !i.folder).map((i) => `- ${i.path}`);
  const folders = items.filter((i) => i.folder).map((i) => `- ${i.path}/`);
  return [
    notes.length && `Attached notes — read each of these with read_note before answering:\n${notes.join('\n')}`,
    folders.length && `Attached folders — list their notes with list_notes (pattern "<folder>/**") and read the ones the question needs:\n${folders.join('\n')}`,
    message,
  ].filter(Boolean).join('\n\n');
}

export function assistantAttach({ panel, assistant, setStatus, api }) {
  const composer = panel.querySelector('.composer');
  const box = composer.querySelector('.prompt-box');
  const chips = el('div', 'attach-chips');
  composer.prepend(chips);
  const veil = el('div', 'attach-veil');
  veil.append(gicon('clip'), el('span', null, 'Drop to attach to your next question'));
  panel.appendChild(veil);
  let attached = [];

  const draw = () => {
    chips.replaceChildren(...attached.map((item, i) => {
      const chip = el('span', 'gw-chip');
      chip.title = item.folder ? `${item.path}/ — its notes` : item.path;
      chip.append(mark(item), el('span', null, label(item)));
      const x = el('button', 'gw-chip-x', '×');
      x.type = 'button';
      x.title = 'Remove';
      x.addEventListener('click', () => { attached.splice(i, 1); draw(); });
      chip.appendChild(x);
      return chip;
    }));
  };
  const add = (items) => {
    const fresh = items.filter((n) => !attached.some((a) => a.path === n.path));
    if (attached.length + fresh.length > LIMIT) setStatus(`At most ${LIMIT} attachments to one question`);
    attached = [...attached, ...fresh].slice(0, LIMIT);
    draw();
  };

  // --- picking: the + opens the system file picker; @ at the start of a word searches ------------
  const picker = attachPicker({ host: composer, load: () => api.vault.tree(), onPick: (item) => add([item]) });
  const attach = el('button', 'attach-button');
  attach.type = 'button';
  attach.title = 'Attach notes, or research — or type @ to search';
  attach.setAttribute('aria-label', 'Attach notes or start research');
  attach.append(gicon('plus'));
  attach.addEventListener('mousedown', (e) => e.preventDefault());
  const pick = async () => {
    picker.close(false);
    let chosen;
    try { chosen = await api.assistant.pickAttachments(); } catch (e) { setStatus(`Could not attach: ${e.message}`); return; }
    if (chosen.outside) setStatus('The assistant reads this vault; files from elsewhere are left out');
    else if (chosen.other) setStatus('The assistant reads notes and folders; other files are left out');
    add(chosen.items);
    assistant.prompt.focus();
  };

  // --- the + menu: attach, or research ------------------------------------------------------------
  // As Codex and ChatGPT do it: a compact list right above the +, an icon and a word per line, and a
  // mode as a switch on its line. A mode that is on shows as a pill beside the +, in the composer's
  // own bar, where it stays until it is switched off — not as one more chip above the prompt.
  let researching = false;
  const placeholder = assistant.prompt.placeholder;
  const pill = el('span', 'mode-pill');
  pill.hidden = true;
  pill.append(gicon('book'), el('span', null, 'Research'));
  const off = el('button', 'mode-pill-x');
  off.type = 'button'; off.title = 'Ask normally instead'; off.setAttribute('aria-label', 'Turn research off');
  off.append(gicon('close'));
  off.addEventListener('click', () => { setResearch(false); assistant.prompt.focus(); });
  pill.append(off);
  const setResearch = (on) => {
    researching = on;
    assistant.prompt.placeholder = on ? 'What should the research resolve?' : placeholder;
    composer.classList.toggle('is-researching', on);
    pill.hidden = !on;
    research.checked = on;
  };
  const menu = el('div', 'plus-menu');
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  const item = (icon, text, run, end) => {
    const b = el('button', 'plus-item');
    b.type = 'button'; b.setAttribute('role', end ? 'menuitemcheckbox' : 'menuitem');
    b.append(gicon(icon), el('span', 'plus-item-name', text));
    if (end) b.append(end);
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => { closeMenu(); run(); });
    return b;
  };
  // The switch is the row's state, drawn; the row is what is clicked.
  const research = el('input', 'switch');
  research.type = 'checkbox'; research.tabIndex = -1; research.setAttribute('aria-hidden', 'true');
  research.addEventListener('click', (e) => e.preventDefault());
  const researchItem = item('book', 'Research', () => { setResearch(!researching); assistant.prompt.focus(); }, research);
  menu.append(item('clip', 'Add notes or folders', pick), researchItem);
  const closeMenu = () => { menu.hidden = true; attach.setAttribute('aria-expanded', 'false'); attach.classList.remove('is-on'); };
  attachKernelPlusMenu(menu, { closeMenu, gicon });
  // Placed against the + itself, wherever the layout has put it.
  const place = () => {
    const at = attach.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(at.left - 4, innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.bottom = `${innerHeight - at.top + 6}px`;
  };
  attach.setAttribute('aria-haspopup', 'menu');
  attach.addEventListener('click', () => {
    if (!menu.hidden) { closeMenu(); return; }
    researchItem.setAttribute('aria-checked', String(researching));
    menu.hidden = false; attach.setAttribute('aria-expanded', 'true'); attach.classList.add('is-on');
    place();
    menu.querySelector('button').focus();
  });
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll('button')], i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { closeMenu(); attach.focus(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus(); }
  });
  document.addEventListener('mousedown', (e) => { if (!menu.hidden && !menu.contains(e.target) && !attach.contains(e.target)) closeMenu(); });
  window.addEventListener('resize', closeMenu);
  document.body.append(menu);
  // The pill rides beside the + in the expanded bar; the side panel's + floats in the prompt's corner,
  // so there the pill sits just above the prompt instead.
  const row = panel.closest('.body-row');
  const seat = () => { if (row?.classList.contains('is-assistant-wide') && attach.parentElement) attach.after(pill); else box.before(pill); };
  row?.addEventListener('assistant-layout', () => requestAnimationFrame(seat));
  box.appendChild(attach);
  assistant.composerLayout?.();
  seat();
  assistant.prompt.addEventListener('input', (e) => {
    const p = assistant.prompt, at = p.selectionStart;
    if (e.data !== '@' || at < 1 || (at > 1 && !/\s/.test(p.value[at - 2]))) return;
    // The @ was a way in, not part of the question.
    p.value = p.value.slice(0, at - 1) + p.value.slice(at);
    p.setSelectionRange(at - 1, at - 1);
    p.dispatchEvent(new Event('input'));
    picker.open(p);
  });

  // --- dragging from the file tree ------------------------------------------------------------------
  panel.addEventListener('dragover', (e) => {
    if (!carriesPaths(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'link';
    panel.classList.add('is-attaching');
  });
  panel.addEventListener('dragleave', (e) => { if (!panel.contains(e.relatedTarget)) panel.classList.remove('is-attaching'); });
  panel.addEventListener('drop', async (e) => {
    if (!carriesPaths(e)) return;
    e.preventDefault();
    panel.classList.remove('is-attaching');
    let paths = [];
    try { paths = JSON.parse(e.dataTransfer.getData(PATHS) || '[]').filter((p) => typeof p === 'string'); } catch { /* nothing usable */ }
    // A folder is a path the tree has as one; anything else must be a note.
    const folders = new Set();
    if (paths.some((p) => !NOTE.test(p))) {
      const walk = (nodes) => { for (const n of nodes || []) if (n.kind === 'dir') { folders.add(n.path); walk(n.children); } };
      walk(await api.vault.tree().catch(() => []));
    }
    const items = paths.filter((p) => NOTE.test(p) || folders.has(p)).map((p) => ({ path: p, folder: folders.has(p) }));
    if (items.length < paths.length) setStatus('The assistant reads notes and folders; other files are left out');
    add(items);
    panel.dataset.open = 'true';
    assistant.prompt.focus();
  });

  // The request carries the list; the chat shows the question as typed, with the attachments under it.
  const turn = assistant.api.turn;
  let sending = null;
  assistant.api = {
    ...assistant.api,
    turn: (message, active) => turn(sending ? withAttachments(message, sending) : message, active),
  };
  // The wrapper owns attachments, not the argument list: a start's receipt rides through it.
  const send = assistant.send.bind(assistant);
  assistant.send = async (text, options) => {
    if (!researching && !options?.receipt && text.trim() && await assistant.steerResearch?.(text)) return;
    if (researching && !options?.receipt && text.trim() && !assistant.busy) {
      setResearch(false);
      return assistant.startResearch(text, []);
    }
    if (!attached.length || !text.trim() || assistant.busy) return send(text, options);
    sending = attached;
    attached = [];
    draw();
    const done = send(text, options);
    const bubble = [...assistant.chat.querySelectorAll('.msg[data-from="you"]')].pop();
    if (bubble) {
      const list = el('span', 'attach-list');
      for (const item of sending) { const c = el('span', 'attach-item'); c.append(mark(item), el('span', null, label(item))); list.appendChild(c); }
      bubble.appendChild(list);
    }
    try { await done; } finally { sending = null; }
  };

  return { get attached() { return attached.map((a) => a.path); } };
}
