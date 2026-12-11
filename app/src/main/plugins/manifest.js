'use strict';
/*
 * A plugin is a folder with a `plugin.json`:
 *
 *   { "id": "read-aloud", "name": "Read aloud", "version": "0.1.0", "description": "…",
 *     "main": "main.js",            // optional: runs in the app's main process
 *     "renderer": "renderer.js",    // optional: an ES module loaded into the window
 *     "styles": ["style.css"],      // optional
 *     "permissions": ["vault.read"], // what its main entry may ask of the app
 *     "provides": ["assistant"]       // optional: a part of the full app this plugin brings into the window
 *   }
 *
 * Plugins are code the person chose to install, like an editor extension: the permissions below
 * gate what the *host* hands a plugin and are shown before it is enabled. They are not a sandbox
 * for Node code in `main`.
 */
const PERMISSIONS = Object.freeze({
  'vault.read': 'Read notes in the open vault',
  'vault.write': 'Create and change notes in the open vault',
  storage: 'Keep its own settings and files',
  network: 'Use the network, for example to download a model',
  process: 'Run helper programs',
});
/** Parts of the full app a plugin can bring in. Lite's window hides each until a plugin that provides it is on. */
const FEATURES = Object.freeze(['assistant', 'goals', 'browser', 'social', 'networks']);
const ID = /^[a-z][a-z0-9-]{1,39}$/;
const PLAIN_FILE = /^(?!.*\.\.)(?!\/)[A-Za-z0-9_./-]{1,120}$/;

function parse(text, dirName) {
  let m;
  try { m = JSON.parse(text); } catch { throw new Error('plugin.json is not valid JSON'); }
  if (!m || typeof m !== 'object') throw new Error('plugin.json must be an object');
  if (!ID.test(m.id || '')) throw new Error('id must be 3–40 lowercase letters, digits or dashes');
  if (m.id !== dirName) throw new Error(`folder name "${dirName}" must equal the plugin id "${m.id}"`);
  if (typeof m.name !== 'string' || !m.name.trim() || m.name.length > 60) throw new Error('name is required');
  if (!/^\d+\.\d+\.\d+$/.test(m.version || '')) throw new Error('version must look like 1.2.3');
  const files = [m.main, m.renderer, ...(m.styles || [])].filter(Boolean);
  for (const f of files) if (typeof f !== 'string' || !PLAIN_FILE.test(f)) throw new Error(`"${f}" is not a plain relative file`);
  const permissions = [...new Set(m.permissions || [])];
  for (const p of permissions) if (!PERMISSIONS[p]) throw new Error(`unknown permission "${p}"`);
  return { id: m.id, name: m.name.trim(), version: m.version, description: String(m.description || '').slice(0, 300),
    main: m.main || null, renderer: m.renderer || null, styles: [...(m.styles || [])], permissions,
    platforms: Array.isArray(m.platforms) ? m.platforms.filter(p => typeof p === 'string') : null,
    provides: [...new Set(m.provides || [])].filter(f => { if (!FEATURES.includes(f)) throw new Error(`unknown feature "${f}"`); return true; }),
    defaultEnabled: m.defaultEnabled === true };
}
module.exports = { parse, PERMISSIONS, FEATURES, ID };
