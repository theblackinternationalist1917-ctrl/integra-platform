/*
 * Zero-Trust Integra Studio Live Canvas Pane (Renderer).
 *
 * Renders AI-authored live graphics, animations, OSINT graphs, and interactive tools inside
 * a strictly sandboxed `<iframe sandbox="allow-scripts">` loaded over `integra-studio://`.
 * Zero `innerHTML`, zero Node access, and closed-loop diagnostic forwarding so Red/Blue can
 * self-repair runtime canvas errors automatically.
 */

export function createKernelStudio(kernelApi) {
  const drawer = document.createElement('section');
  drawer.className = 'kernel-studio-drawer';
  drawer.setAttribute('aria-label', 'Integra Studio Live Canvas');
  drawer.hidden = true;

  const head = document.createElement('header');
  head.className = 'kernel-studio-head';

  const titleEl = document.createElement('span');
  titleEl.className = 'kernel-studio-title';
  titleEl.textContent = 'Integra Studio';

  const actions = document.createElement('div');
  actions.className = 'kernel-studio-actions';

  const statusEl = document.createElement('span');
  statusEl.className = 'kernel-studio-status';
  statusEl.textContent = 'Sandbox ready';

  const exportBtn = document.createElement('button');
  exportBtn.type = 'button';
  exportBtn.className = 'kernel-trigger';
  exportBtn.textContent = 'Export .integra';

  const expandBtn = document.createElement('button');
  expandBtn.type = 'button';
  expandBtn.className = 'kernel-trigger';
  expandBtn.textContent = 'Expand';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'kernel-trigger';
  closeBtn.textContent = 'Close';

  actions.append(statusEl, exportBtn, expandBtn, closeBtn);
  head.append(titleEl, actions);

  const frame = document.createElement('iframe');
  frame.className = 'kernel-studio-frame';
  // Zero-Trust Tier A: allow-scripts ONLY (no allow-same-origin, no popups, no forms, no Node).
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('referrerpolicy', 'no-referrer');

  drawer.append(head, frame);
  document.body.append(drawer);

  let activeWidgetId = null;

  function showWidget({ widgetId, title, url }) {
    activeWidgetId = widgetId;
    titleEl.textContent = title || widgetId || 'Integra Studio';
    statusEl.textContent = 'Running (Zero-Trust Sandbox)';
    if (url && url.startsWith('integra-studio://')) {
      frame.src = url;
    }
    drawer.hidden = false;
  }

  function toggle() {
    drawer.hidden = !drawer.hidden;
  }

  expandBtn.addEventListener('click', () => {
    const expanded = drawer.classList.toggle('is-expanded');
    expandBtn.textContent = expanded ? 'Compact' : 'Expand';
  });

  closeBtn.addEventListener('click', () => {
    drawer.hidden = true;
  });

  exportBtn.addEventListener('click', async () => {
    if (!activeWidgetId || !kernelApi?.studio?.export) return;
    statusEl.textContent = 'Packaging...';
    try {
      const pkg = await kernelApi.studio.export(activeWidgetId, {});
      statusEl.textContent = `Packaged (${String(pkg.manifestHash || '').slice(0, 8)})`;
    } catch {
      statusEl.textContent = 'Export failed';
    }
  });

  // Closed-loop error & telemetry bridge back into main StudioSandbox for model self-repair.
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.channel !== 'integra-studio' || typeof data.widgetId !== 'string') return;
    if (data.type === 'ready') {
      statusEl.textContent = 'Live';
    } else if (data.type === 'error') {
      statusEl.textContent = 'Runtime error captured';
      kernelApi?.studio?.diagnostic?.(data.widgetId, 'error', data.payload || {});
    } else if (data.type === 'log') {
      kernelApi?.studio?.diagnostic?.(data.widgetId, 'log', data.payload || {});
    }
  });

  // Auto-open live canvas whenever Red or Blue emits a new studio_emit widget.
  kernelApi?.studio?.onEvent?.((evt) => {
    if (!evt) return;
    if (evt.status === 'cleared') {
      if (evt.widgetId === activeWidgetId) {
        activeWidgetId = null;
        frame.removeAttribute('src');
        drawer.hidden = true;
      }
      return;
    }
    if (evt.url) showWidget(evt);
  });

  return { showWidget, toggle, drawer };
}
