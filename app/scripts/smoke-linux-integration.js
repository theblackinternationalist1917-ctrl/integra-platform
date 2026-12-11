#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
assert.equal(process.platform, 'linux'); assert.ok(process.env.INTEGRA_APP?.endsWith('.AppImage'));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-integration-'));
try {
  const image = path.join(scratch, 'Integra " $100%.AppImage');
  fs.linkSync(process.env.INTEGRA_APP, image);
  const env = { ...process.env, HOME: scratch, XDG_CONFIG_HOME: path.join(scratch, 'config'), XDG_DATA_HOME: path.join(scratch, 'data') };
  execFileSync('sh', [path.join(__dirname, 'integrate-appimage.sh'), image], { env, stdio: 'inherit', timeout: 120000 });
  const desktop = path.join(env.XDG_DATA_HOME, 'applications/integra.desktop');
  execFileSync('desktop-file-validate', [desktop], { env, stdio: 'inherit' });
  for (const mime of ['x-scheme-handler/integra', 'application/x-integra-plan'])
    assert.equal(execFileSync('xdg-mime', ['query', 'default', mime], { env, encoding: 'utf8' }).trim(), 'integra.desktop');
  const file = path.join(scratch, 'Example.integraplan'); fs.writeFileSync(file, 'test');
  assert.equal(execFileSync('xdg-mime', ['query', 'filetype', file], { env, encoding: 'utf8' }).trim(), 'application/x-integra-plan');
  assert.ok(fs.existsSync(path.join(env.XDG_DATA_HOME, 'icons/hicolor/256x256/apps/integra.png')));
  console.log('AppImage user integration passed: quoted path, icon, plan MIME and invitation handlers.');
} finally { fs.rmSync(scratch, { recursive: true, force: true }); }
