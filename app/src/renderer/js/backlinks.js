/*
 * Linked mentions: the notes that point at the one you are reading.
 *
 * Placed under the note rather than in a side panel. A vault's structure is part of the
 * document you are in, not a separate view of it, and putting the list at the end means you
 * meet it having finished reading — which is when "what else touches this" is actually the
 * question.
 *
 * Collapsed state is remembered per vault, not per note. Someone who does not want this
 * section does not want it on any note, and asking them to close it again each time they
 * navigate is the kind of small friction that gets a feature turned off for good.
 */

import { el } from './dom.js';
import { titleOf } from './notes.js';

const STORAGE_KEY = 'integra.backlinks.open';

/**
 * A mention line with the link itself marked.
 *
 * Text nodes throughout: this is a line out of someone's note, and the renderer forbids
 * `innerHTML` precisely so that a note containing markup cannot become markup.
 */
function mentionText(text) {
  const wrap = el('span', 'bl-text');
  const pattern = /\[\[([^\]\n]+)\]\]/g;
  let at = 0;
  let match = pattern.exec(text);
  while (match) {
    if (match.index > at) wrap.appendChild(document.createTextNode(text.slice(at, match.index)));
    // The alias is what the sentence actually reads as, so that is what is shown.
    const [target, alias] = match[1].split('|');
    wrap.appendChild(el('span', 'bl-link', (alias || target).trim()));
    at = match.index + match[0].length;
    match = pattern.exec(text);
  }
  if (at < text.length) wrap.appendChild(document.createTextNode(text.slice(at)));
  return wrap;
}

export class Backlinks {
  /**
   * @param {HTMLElement} host where the section is appended
   * @param {object} options `{ api, onOpen(path, line) }`
   */
  constructor(host, { api, onOpen }) {
    this.api = api;
    this.onOpen = onOpen;
    this.path = null;
    this.token = 0;

    this.root = el('section', 'backlinks');
    this.root.hidden = true;

    this.toggle = el('button', 'bl-head');
    this.toggle.type = 'button';
    this.caret = el('span', 'bl-caret');
    this.toggle.appendChild(this.caret);
    this.label = el('span', 'bl-label', 'Linked mentions');
    this.toggle.appendChild(this.label);
    this.count = el('span', 'bl-count');
    this.toggle.appendChild(this.count);
    this.toggle.addEventListener('click', () => this.setOpen(!this.isOpen));
    this.root.appendChild(this.toggle);

    this.list = el('div', 'bl-list');
    this.root.appendChild(this.list);

    host.appendChild(this.root);
    this.setOpen(this.#restore());
  }

  get isOpen() {
    return this.root.dataset.open === 'true';
  }

  /** Reading storage can throw in a private window, and a thrown read must not break boot. */
  #restore() {
    try {
      return localStorage.getItem(STORAGE_KEY) !== 'false';
    } catch {
      return true;
    }
  }

  setOpen(open) {
    this.root.dataset.open = String(open);
    this.toggle.setAttribute('aria-expanded', String(open));
    this.list.hidden = !open;
    try {
      localStorage.setItem(STORAGE_KEY, String(open));
    } catch {
      // A preference that cannot be saved is still a preference for this session.
    }
  }

  clear() {
    this.path = null;
    this.token += 1; // any answer still in flight is for a note that is no longer open
    this.root.hidden = true;
    this.list.replaceChildren();
  }

  /**
   * Load and render the mentions for `path`.
   *
   * The token guards against the answer for a previous note arriving after you have already
   * moved on — the index may have to scan a large vault on its first call, which is exactly
   * long enough for someone to click another note.
   */
  async show(path) {
    this.path = path;
    const mine = (this.token += 1);

    let groups = [];
    try {
      groups = await this.api.vault.backlinks(path);
    } catch {
      // No backlinks is the honest rendering of "could not find out".
      groups = [];
    }
    if (mine !== this.token) return;

    this.list.replaceChildren();
    const total = groups.reduce((sum, group) => sum + group.mentions.length, 0);
    this.count.textContent = total ? String(total) : '';
    // Hidden entirely when nothing points here, rather than shown as an empty section. A
    // note with no mentions is the common case, and a permanent "0 mentions" under every
    // note is noise on most of them.
    this.root.hidden = total === 0;

    for (const group of groups) this.list.appendChild(this.#group(group));
  }

  #group({ path, mentions }) {
    const node = el('div', 'bl-group');

    const title = el('button', 'bl-note');
    title.type = 'button';
    title.appendChild(el('span', 'bl-note-title', titleOf(path)));
    // `lastIndexOf` returns -1 for a note at the vault root, and `slice(0, -1)` quietly
    // drops the last character instead of yielding nothing — which rendered `inbox.md` as
    // being in a folder called `inbox.m`.
    const cut = path.lastIndexOf('/');
    if (cut > 0) title.appendChild(el('span', 'bl-note-dir', path.slice(0, cut)));
    title.addEventListener('click', () => this.onOpen(path, mentions[0]?.line));
    node.appendChild(title);

    for (const mention of mentions) {
      const row = el('button', 'bl-mention');
      row.type = 'button';
      row.appendChild(mentionText(mention.text));
      // Jumping to the line is the point: a mention you cannot get to is a citation, not a
      // link.
      row.addEventListener('click', () => this.onOpen(path, mention.line));
      node.appendChild(row);
    }
    return node;
  }
}
