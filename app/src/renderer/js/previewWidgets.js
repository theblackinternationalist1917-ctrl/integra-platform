/*
 * The widgets live preview draws in place of markup: images, checkboxes, and the chips that
 * stand in for wikilinks, tags and highlights.
 *
 * Split from `livePreview.js` when it hit the line ceiling. The seam is real rather than
 * arbitrary — that file decides *where* a decoration goes, and these decide what it looks
 * like once it gets there. Nothing here reads the document.
 */

import { WidgetType } from '@codemirror/view';

/**
 * A link inside a note, resolved to a vault-relative path.
 *
 * Markdown links are relative to the note, so a note in `meetings/` writing `../media/x.png`
 * means `media/x.png` — and resolving that here rather than asking the main process keeps
 * the widget synchronous, which a decoration has to be. Returns null for anything with a
 * scheme; those are remote and never loaded.
 */
export function resolveFrom(notePath, link) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(link)) return null;
  let decoded = link;
  try {
    decoded = decodeURIComponent(link);
  } catch {
    // A stray `%` is not an escape; take the text as written.
  }
  const dir = notePath.includes('/') ? notePath.slice(0, notePath.lastIndexOf('/')) : '';
  const parts = [];
  for (const segment of `${dir ? `${dir}/` : ''}${decoded}`.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') parts.pop();
    else parts.push(segment);
  }
  return parts.length ? parts.join('/') : null;
}

/**
 * An image, shown where it was written.
 *
 * Local files are served over `integra-media:`, which resolves through the vault boundary in
 * the main process — the renderer never handles a filesystem path. Remote images are *not*
 * loaded: opening a note should not tell whoever wrote it that you did, so an `https://`
 * image becomes a button that opens in the browser instead. The CSP enforces the same rule
 * from the other side, so a mistake here fails closed.
 */
export class ImageWidget extends WidgetType {
  constructor(alt, link, notePath) {
    super();
    this.alt = alt;
    this.link = link;
    this.notePath = notePath;
    this.resolved = resolveFrom(notePath, link);
  }

  eq(other) {
    return other.link === this.link && other.alt === this.alt && other.notePath === this.notePath;
  }

  toDOM() {
    if (!this.resolved) {
      const remote = document.createElement('button');
      remote.type = 'button';
      remote.className = 'cm-remote-image';
      remote.textContent = this.alt ? `Remote image — ${this.alt}` : 'Remote image';
      remote.title = `${this.link}\nNot loaded. Click to open in your browser.`;
      remote.dataset.href = this.link;
      return remote;
    }
    const figure = document.createElement('span');
    figure.className = 'cm-image';
    const img = document.createElement('img');
    const context = new URLSearchParams({ from: this.notePath || '', link: this.link });
    img.src = `integra-media://vault/${this.resolved.split('/').map(encodeURIComponent).join('/')}?${context}`;
    img.alt = this.alt || '';
    img.draggable = false;
    // A file that was deleted underneath the note should say so rather than showing the
    // browser's broken-image glyph, which reads as a bug in the app.
    img.addEventListener('error', () => {
      figure.dataset.missing = 'true';
      figure.textContent = `Missing: ${this.link}`;
    });
    figure.appendChild(img);
    return figure;
  }

  /** The image is a thing on the page, not text. Clicking it must not put a caret in it. */
  ignoreEvent() {
    return true;
  }
}

/*
 * A task checkbox.
 *
 * Rendered even on the line the cursor is in, unlike every other construct here. The rule
 * elsewhere is that a construct shows its source where you are working, but a checkbox is
 * not syntax you are editing — it is a control, and one that vanished whenever the caret
 * landed on its line would be maddening.
 */
export class TaskWidget extends WidgetType {
  constructor(checked) {
    super();
    this.checked = checked;
  }
  eq(other) {
    return other.checked === this.checked;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-task';
    el.dataset.checked = String(this.checked);
    el.setAttribute('role', 'checkbox');
    el.setAttribute('aria-checked', String(this.checked));
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

export class ChipWidget extends WidgetType {
  constructor(text, kind, target, title) {
    super();
    this.text = text;
    this.kind = kind;
    this.target = target ?? text;
    this.title = title ?? '';
  }
  // Without this, CodeMirror rebuilds the DOM node on every redraw and a click can land
  // between the teardown and the replacement.
  eq(other) {
    return other.text === this.text && other.kind === this.kind && other.target === this.target
      && other.title === this.title;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = `cm-chip cm-chip-${this.kind}`;
    el.textContent = this.text;
    el.dataset.target = this.target;
    if (this.title) el.title = this.title;
    return el;
  }
  ignoreEvent() {
    return false; // let clicks through, so a wikilink can open a note
  }
}

/** A list bullet, drawn: a dot reads as a list where a `-` reads as punctuation. */
export class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-bullet';
    el.setAttribute('aria-hidden', 'true');
    return el;
  }
}
