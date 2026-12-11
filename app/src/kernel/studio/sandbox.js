'use strict';
/*
 * Kernel 4 (Main-Process Side): Integra Studio — Zero-Trust Real-Time Live Canvas & Tool Forge.
 *
 * DeepSeek-Harness-inspired real-time graphics, animations, charts, interactive OSINT graphs,
 * and mini-workbenches — hardened for Electron:
 * - Served over an isolated `integra-studio://<widget-id>/index.html` protocol into a locked
 *   `<iframe sandbox="allow-scripts">` (NO allow-same-origin, NO Node, NO window.integra, NO innerHTML).
 * - Data flows strictly ONE-WAY from CapGate-checked WorkspaceGraph bindings via frozen JSON.
 * - Runtime JS/render errors report back so even Red-4B / Blue-4B can self-repair in 1 turn.
 * - Exportable as a signed `.integra` `widget` package; plugin promotion rejects unreviewed main.js Node code.
 */
const crypto = require('node:crypto');
const { hashBytes } = require('../mesh/crypto');
const { createPackage } = require('../mesh/package');

const STUDIO_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'self'",
  "style-src 'unsafe-inline' 'self'",
  "img-src data: blob:",
  "font-src data:",
  "connect-src 'none'",
  "form-action 'none'",
  "frame-ancestors 'self' file:",
].join('; ');

const SAFE_WIDGET_ID = /^[a-z0-9][a-z0-9_-]{1,47}$/;

function escapeScriptClose(str) {
  return String(str || '').replace(/<\/script/gi, '<\\/script');
}

function buildSandboxedDocument({ widgetId, title, html = '', css = '', js = '', boundData = {} }) {
  const safeJson = escapeScriptClose(JSON.stringify(boundData));
  const safeJs = escapeScriptClose(js);
  const safeCss = String(css || '').replace(/<\/style/gi, '<\\/style');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${STUDIO_CSP}">
<title>${String(title || widgetId).replace(/[<>&"]/g, '')}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; padding: 12px; background: #0f1115; color: #e8ecf2; font-family: system-ui, sans-serif; }
  ${safeCss}
</style>
</head>
<body>
${html || '<div id="app"></div>'}
<script>
(function(){
  const WIDGET_ID = ${JSON.stringify(widgetId)};
  const send = (type, payload) => {
    try { window.parent.postMessage({ channel: 'integra-studio', widgetId: WIDGET_ID, type, payload }, '*'); } catch {}
  };
  window.Studio = Object.freeze({
    widgetId: WIDGET_ID,
    data: Object.freeze(${safeJson}),
    log: (...args) => send('log', { text: args.map(String).join(' ') }),
    emitMetric: (name, value) => send('metric', { name: String(name), value }),
    exportSvg: (selector) => {
      const el = document.querySelector(selector || 'svg');
      if (!el) return send('error', { message: 'No SVG element found to export' });
      send('export', { kind: 'svg', content: new XMLSerializer().serializeToString(el) });
    },
    exportCanvasPng: (selector) => {
      const el = document.querySelector(selector || 'canvas');
      if (!el || typeof el.toDataURL !== 'function') return send('error', { message: 'No Canvas element found' });
      send('export', { kind: 'png', content: el.toDataURL('image/png') });
    },
  });
  window.addEventListener('error', (e) => send('error', { message: e.message, line: e.lineno, col: e.colno }));
  window.addEventListener('unhandledrejection', (e) => send('error', { message: String(e.reason || 'Unhandled rejection') }));
  const origErr = console.error.bind(console);
  console.error = (...args) => { send('error', { message: args.map(String).join(' ') }); origErr(...args); };
  window.addEventListener('DOMContentLoaded', () => send('ready', { title: document.title }));
})();
</script>
<script>
${safeJs}
</script>
</body>
</html>`;
}

class StudioSandbox {
  /**
   * @param {object} opts
   * @param {import('../cap/lease').CapGate} opts.capGate
   * @param {import('../graph/workspaceGraph').WorkspaceGraph} opts.graph
   */
  constructor({ capGate, graph }) {
    this.capGate = capGate;
    this.graph = graph;
    this.widgets = new Map(); // widgetId -> { widgetId, title, html, css, js, bindings, document, hash, errors[], logs[], updatedAt }
  }

  /**
   * Core Tool `studio_emit`: create or hot-reload a zero-trust live canvas widget.
   * Resolves declared read-only `bindings` strictly through CapGate + WorkspaceGraph.
   */
  emit(leaseOrId, { widgetId, title = 'Live Studio', html = '', css = '', js = '', bindings = [], action = 'render' }) {
    const lease = this.capGate.assertLive(leaseOrId);
    const id = widgetId || `w-${crypto.randomBytes(4).toString('hex')}`;
    if (!SAFE_WIDGET_ID.test(id)) throw new Error(`Invalid Studio widgetId: ${id}`);

    if (action === 'clear') {
      this.widgets.delete(id);
      return { widgetId: id, status: 'cleared' };
    }

    const boundData = {};
    for (const b of bindings || []) {
      if (!b || !b.name || !b.uri) continue;
      const slice = this.graph.read(lease, {
        uri: b.uri,
        mode: b.mode || 'range',
        startLine: b.startLine || 1,
        endLine: b.endLine || 200,
        maxChars: Math.min(24000, Number(b.maxChars) || 12000),
      });
      boundData[String(b.name)] = { uri: slice.uri, rev: slice.rev, content: slice.content, truncated: slice.truncated };
    }

    const document = buildSandboxedDocument({ widgetId: id, title, html, css, js, boundData });
    const hash = hashBytes(Buffer.from(document, 'utf8'), 'integra:studio:widget:v2');
    const record = {
      widgetId: id,
      title: String(title).slice(0, 120),
      html,
      css,
      js,
      bindings: [...(bindings || [])],
      document,
      hash,
      url: `integra-studio://${id}/index.html?h=${hash.slice(0, 12)}`,
      errors: [],
      logs: [],
      updatedAt: Date.now(),
    };
    this.widgets.set(id, record);
    return {
      widgetId: id,
      url: record.url,
      hash,
      boundKeys: Object.keys(boundData),
      status: 'rendered',
    };
  }

  /** Feed runtime diagnostics captured from the iframe back to the agent self-repair loop. */
  recordDiagnostic(widgetId, type, payload) {
    const w = this.widgets.get(widgetId);
    if (!w) return false;
    if (type === 'error') {
      w.errors.push({ ts: Date.now(), ...(payload || {}) });
      if (w.errors.length > 32) w.errors.shift();
    } else if (type === 'log') {
      w.logs.push({ ts: Date.now(), text: String(payload?.text || '').slice(0, 500) });
      if (w.logs.length > 64) w.logs.shift();
    }
    return true;
  }

  getDiagnostics(widgetId) {
    const w = this.widgets.get(widgetId);
    if (!w) throw new Error(`Unknown studio widget: ${widgetId}`);
    return { widgetId, hash: w.hash, errors: [...w.errors], logs: [...w.logs] };
  }

  /** Serve a widget HTML payload for the Electron `integra-studio://` protocol handler. */
  serveProtocolResponse(widgetId) {
    const w = this.widgets.get(widgetId);
    if (!w) return { status: 404, headers: { 'Content-Type': 'text/plain' }, body: 'Widget not found' };
    return {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': STUDIO_CSP,
        'X-Content-Type-Options': 'nosniff',
      },
      body: w.document,
    };
  }

  /** Export a Studio widget as a universal signed `.integra` `widget` package (Solo/Subnet/Global/Commons). */
  async exportAsPackage(widgetId, { cas, identity, tags = [], summary = '' }) {
    const w = this.widgets.get(widgetId);
    if (!w) throw new Error(`Unknown studio widget: ${widgetId}`);
    return createPackage({
      cas,
      identity,
      kind: 'widget',
      id: w.widgetId,
      title: w.title,
      files: {
        'widget.json': JSON.stringify({ title: w.title, bindings: w.bindings, sandbox: 'tier-a' }, null, 2),
        'index.html': w.html || '<div id="app"></div>',
        'style.css': w.css || '',
        'script.js': w.js || '',
      },
      meta: { tags: ['studio-widget', ...tags], summary, sandboxTier: 'A' },
      publicCommons: true,
    });
  }

  /**
   * Tier B Promotion Gate: prepare an audited renderer-only plugin bundle for `PluginHost`.
   * Explicitly forbids auto-generating Node `main.js` entries from LLM output.
   */
  preparePluginPromotion(widgetId, { pluginId, permissions = [] }) {
    const w = this.widgets.get(widgetId);
    if (!w) throw new Error(`Unknown studio widget: ${widgetId}`);
    if (!/^[a-z][a-z0-9-]{2,39}$/.test(pluginId)) throw new Error('Invalid plugin id');
    const forbidden = permissions.filter((p) => ['process', 'network'].includes(p));
    if (forbidden.length) {
      throw new Error(`Promoted Studio widgets may not request host permissions: ${forbidden.join(', ')}`);
    }
    const manifest = {
      id: pluginId,
      name: w.title,
      version: '0.1.0',
      description: `Promoted from Integra Studio widget ${w.widgetId}`,
      main: null, // Strictly renderer/sandbox-only; never auto-promoted into Node main process.
      renderer: 'renderer.js',
      styles: ['style.css'],
      permissions: [...new Set(permissions)],
    };
    const bundleHash = hashBytes(Buffer.from(JSON.stringify(manifest) + w.js + w.css, 'utf8'), 'integra:plugin:promo:v2');
    return {
      requiresExplicitApproval: true,
      bundleHash,
      manifest,
      files: { 'plugin.json': JSON.stringify(manifest, null, 2), 'renderer.js': w.js, 'style.css': w.css },
    };
  }
}

module.exports = { StudioSandbox, STUDIO_CSP, buildSandboxedDocument };
