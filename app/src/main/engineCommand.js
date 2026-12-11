'use strict';
const fs = require('node:fs');
const path = require('node:path');
function resolveEngineCommand(prefs = {}, { app, env = process.env, resourcesPath = process.resourcesPath } = {}) {
  if (env.INTEGRA_ENGINE) return [env.INTEGRA_ENGINE];
  app ||= require('electron').app;
  const bundled = path.join(resourcesPath, 'engine', process.platform === 'win32' ? 'integra-engine.exe' : 'integra-engine');
  if (fs.existsSync(bundled)) return [bundled];
  const local = path.join(app.getAppPath(), 'engine.local.json');
  if (!app.isPackaged && fs.existsSync(local)) return JSON.parse(fs.readFileSync(local, 'utf8')).command;
  return ['integra-engine'];
}
module.exports = { resolveEngineCommand };
