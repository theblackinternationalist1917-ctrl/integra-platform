/* One full-width reader toolbar above same-type panes. Move the focused reader's own controls,
 * keeping its selection, permissions and handlers; switching panes never recreates a reader. */
export function paneToolbar({ root, slots, host }) {
  const shared = document.createElement('div');
  shared.className = 'pane-toolbar';
  shared.hidden = true;
  shared.setAttribute('role', 'toolbar');
  host.append(shared);
  let active = null, mounted = null, members = [];

  function restore() {
    if (!mounted) return;
    const { root: home, bar, next } = mounted;
    home.insertBefore(bar, next?.parentNode === home ? next : null);
    mounted = null;
  }

  function refresh(preferred) {
    const all = slots();
    const entries = all.map(slot => ({ slot, tools: slot.viewer.toolbar }));
    const same = entries.length > 1 && entries.every(e => e.tools && e.tools.kind === entries[0].tools?.kind);
    const available = same ? entries : [];
    const target = available.find(e => e.slot === preferred) || available.find(e => e.slot === active)
      || available.find(e => e.slot.live) || available[0];
    if (mounted?.bar !== target?.tools.bar) restore();
    for (const home of members) home.classList.remove('has-shared-tools');
    members = available.map(e => e.tools.root);
    for (const home of members) home.classList.add('has-shared-tools');
    active = target?.slot || null;
    root.classList.toggle('has-shared-toolbar', Boolean(target));
    for (const slot of all) slot.el.classList.toggle('is-toolbar-active', slot === active);
    shared.hidden = !target;
    if (!target) return;
    const { tools } = target;
    shared.className = `pane-toolbar pdf-reader ${tools.kind === 'pdf' ? '' : `${tools.kind}-reader`}`;
    shared.setAttribute('aria-label', `Tools for ${tools.path}`);
    shared.title = `Tools for ${tools.path}`;
    if (!mounted) {
      mounted = { ...tools, next: tools.bar.nextSibling };
      shared.append(tools.bar);
    }
  }

  function select(event) {
    if (shared.hidden) return;
    const slot = slots().find(s => s.el === event.target.closest?.('.pane'));
    if (slot && !event.target.closest('.pane-close')) refresh(slot);
  }
  root.addEventListener('pointerdown', select, true);
  root.addEventListener('focusin', select);
  root.addEventListener('integra:viewer-changed', event => {
    const slot = slots().find(s => s.el.contains(event.target));
    refresh(event.detail?.opened && slot?.live ? slot : null);
  });
  return { refresh, get active() { return active; } };
}
