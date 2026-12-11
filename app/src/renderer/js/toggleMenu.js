// A menu's own button should close it, as everywhere else: the outside-press that dismisses a
// menu also lands on the button that opened it, and the click after it would open the menu again.
// Menus open from async handlers as well, so the opening press is the last left press (a moment
// ago), not whatever event happens to be running.
const SPOT = 'button, [role="button"], [aria-haspopup], summary';
const spot = (target) => target?.closest?.(SPOT) ?? target ?? null;
let press = null;
if (typeof addEventListener === 'function') addEventListener('pointerdown', (e) => { press = e.button === 0 ? { target: e.target, at: performance.now() } : null; }, true);
const lastPress = () => (press && performance.now() - press.at < 800 ? spot(press.target) : null);

export function toggleGuard() {
  let opener = null, dismissed = null, at = 0;
  return {
    /** Call as a menu opens: true means this press only just closed it, so it should stay shut. */
    blocks() {
      const here = lastPress();
      if (here && here === dismissed && performance.now() - at < 1000) { dismissed = null; return true; }
      opener = here;
      return false;
    },
    /** Call from the outside-press handler, before closing. */
    dismissing(event) {
      dismissed = opener && event.button === 0 && spot(event.target) === opener ? opener : null;
      at = performance.now();
      opener = null;
    },
  };
}
