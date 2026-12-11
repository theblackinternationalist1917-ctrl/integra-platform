/*
 * Streamed text, revealed smoothly (Settings → Appearance → Replies: Plain text). The model's
 * words arrive in bursts; this puts them on screen a few words per frame, each piece fading in
 * (`.reveal` in assistant.css), at a pace set by the backlog, so it never falls far behind:
 * a twelfth of what is waiting goes out each frame, which halves any backlog in about 130 ms.
 */

/** Where the next piece ends: a share of the backlog, never less than a few characters, and
    always at the end of a word, so words appear whole. */
export function nextCut(shown, target) {
  if (shown >= target.length) return target.length;
  const cut = shown + Math.max(3, Math.ceil((target.length - shown) / 12));
  if (cut >= target.length) return target.length;
  const space = target.indexOf(' ', cut);
  return space < 0 ? target.length : space + 1;
}

/** Whether the person asked for less motion (the app's own setting, or the system's). */
export function calm() {
  const motion = document.documentElement.dataset.motion;
  return motion === 'off' || motion === 'reduced' || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
}

/** How long a piece takes to fade in (`.msg .reveal` in assistant.css). */
const FADE_MS = 360;

export class Reveal {
  /** `still`: show text as it arrives, without the reveal. `onGrow`: after each piece.
      `paint(el, text, fade)`: draw the text so far itself (as Markdown, chatMarkdown.js) instead of
      appending plain pieces; `fade` is the pieces still fading in, as source ranges with the
      (negative) delay that resumes each one where it is, so a redraw never restarts a fade. */
  constructor(el, { still = false, onGrow = () => {}, paint = null } = {}) {
    Object.assign(this, { el, still, onGrow, paint, target: '', shown: 0, frame: 0, waiting: [], pieces: [] });
  }

  draw() {
    const now = performance.now();
    this.pieces = this.pieces.filter((p) => p.to <= this.shown && now - p.at < FADE_MS);
    this.paint(this.el, this.target.slice(0, this.shown), this.pieces.map((p) => ({ from: p.from, to: p.to, delay: p.at - now })));
  }

  /** The whole text so far; what is not yet on screen is revealed over the next frames. */
  set(text) {
    if (!text.startsWith(this.target.slice(0, this.shown))) {
      // The text changed under what is shown (a half-written citation became a whole one):
      // keep the part that still agrees, without animating it again.
      let same = 0; while (same < this.shown && text[same] === this.target[same]) same++;
      this.shown = same; this.target = text;
      if (this.paint) this.draw(); else this.el.textContent = text.slice(0, same);
    }
    this.target = text;
    if (this.still) {
      this.shown = text.length;
      if (this.paint) this.draw(); else this.el.textContent = text;
      this.onGrow(); return this.release();
    }
    if (!this.frame) this.frame = requestAnimationFrame(() => this.tick());
  }

  tick() {
    this.frame = 0;
    const cut = nextCut(this.shown, this.target);
    if (cut > this.shown && this.paint) {
      this.pieces.push({ from: this.shown, to: cut, at: performance.now() });
      this.shown = cut; this.draw(); this.onGrow();
    } else if (cut > this.shown) {
      const piece = document.createElement('span'); piece.className = 'reveal';
      piece.textContent = this.target.slice(this.shown, cut);
      this.el.append(piece); this.shown = cut; this.onGrow();
    }
    if (this.shown < this.target.length) this.frame = requestAnimationFrame(() => this.tick());
    else this.release();
  }

  /** Resolves once everything given so far is on screen. */
  settled() {
    return this.shown >= this.target.length ? Promise.resolve() : new Promise(resolve => this.waiting.push(resolve));
  }

  release() { for (const resolve of this.waiting.splice(0)) resolve(); }

  stop() { cancelAnimationFrame(this.frame); this.frame = 0; this.release(); }
}
