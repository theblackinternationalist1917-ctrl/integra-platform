/*
 * Centre views: the destinations that take the note's place in the middle of the window (Goals,
 * Curriculum, the web browser, and later Atlas and News). One registry instead of each view
 * carrying its own toggle code: a view registers, and this decides what else closes when it
 * opens and where its title-bar button sits.
 *
 * Title-bar buttons sit on one slot rule (shell.css): slot 0 is the window's midline, each slot is
 * 36 px. The Atlas star, when built, is slot 0 with the others either side in TITLEBAR_ORDER.
 * Until it exists the built buttons are packed around the midline instead, so the group is
 * always centred on the window.
 */

export const TITLEBAR_ORDER = ['goals', 'curriculum', 'hub', 'atlas', 'news', 'browser'];

/** Slot of each built button, by id. `built` is any list of ids; order comes from TITLEBAR_ORDER. */
export function slotsFor(built) {
  const ids = TITLEBAR_ORDER.filter((id) => built.includes(id));
  const star = ids.indexOf('hub');
  const origin = star >= 0 ? star : (ids.length - 1) / 2;
  return Object.fromEntries(ids.map((id, i) => [id, i - origin]));
}

/** The calm dot on a button: something in that view wants a look (Goals due, a reminder fired, a failed task). */
export function setAttention(button, on, label) {
  if (!button) return;
  button.dataset.attention = String(Boolean(on));
  if (label) button.setAttribute('aria-label', label);
}

export function createCentreViews({ onError = () => {} } = {}) {
  const views = new Map();
  const listeners = new Set();
  const attention = new Map();

  function notify() {
    for (const fn of listeners) { try { fn(); } catch { /* listener error isolated */ } }
  }

  function place() {
    // Reserve every button already drawn in the shell, including views still starting asynchronously.
    const present = TITLEBAR_ORDER.filter((id) => globalThis.document?.getElementById?.(`toggle-${id}`));
    const slots = slotsFor([...present, ...[...views.values()].filter((v) => v.titlebar !== false && v.button).map((v) => v.id)]);
    for (const [id, slot] of Object.entries(slots)) views.get(id)?.button?.style.setProperty('--slot', String(slot));
  }

  /** view: { id, button?, group?, titlebar?, open(), close({animate}), isOpen(), label? }.
      Views in one group switch among themselves (Goals and Curriculum share a pane). */
  function register(view) {
    views.set(view.id, view);
    view.button?.addEventListener('click', () => toggle(view.id));
    place();
    notify();
  }

  const activeViews = () => [...views.values()].filter((v) => v.isOpen()).map((v) => v.id);
  const active = () => activeViews()[0] ?? null;

  function closeOthers(id) {
    const me = views.get(id);
    for (const v of views.values()) {
      if (v === me || !v.isOpen()) continue;
      if (me.group && v.group === me.group) continue;
      v.close({ animate: false });
    }
  }

  async function open(id) {
    const view = views.get(id);
    if (!view) return;
    closeOthers(id);
    try { await view.open(); } catch (error) {
      try { view.close({ animate: false }); } catch { /* already closed */ }
      onError(view, error);
    } finally {
      notify();
    }
  }

  function close(id = active(), options = { animate: true }) {
    const view = views.get(id);
    if (view?.isOpen()) view.close(options);
    notify();
  }

  function closeAll(options = { animate: true }) {
    for (const v of views.values()) {
      if (v.isOpen()) v.close(options);
    }
    notify();
  }

  const toggle = (id) => (id !== 'hub' && views.get(id)?.isOpen() ? close(id) : open(id));
  const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  const setViewAttention = (id, on, detail = '') => {
    if (on) attention.set(id, detail || 'Attention');
    else attention.delete(id);
    notify();
  };
  const attentionFor = (id) => attention.get(id) || '';
  const hasAttention = () => attention.size > 0;

  return {
    register, open, close, closeAll, toggle, active, activeViews,
    sync: notify, onChange, setViewAttention, attentionFor, hasAttention,
    get: (id) => views.get(id), list: () => [...views.values()],
  };
}

export const centreViews = createCentreViews({
  onError: (view, error) => window.dispatchEvent(new CustomEvent('integra:status', { detail: `${view.label || view.id} couldn't open — ${error?.message || error}` })),
});
