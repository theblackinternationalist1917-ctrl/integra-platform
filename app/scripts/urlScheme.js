'use strict';
/*
 * The `integra://` scheme declared in an app's Info.plist, so a shared-vault invite link
 * (`integra://join/<code>`, src/main/deepLink.js) opens Integra. The link only fills in the
 * Join page; joining still waits for the person to choose a name and a folder.
 */
const { execFileSync } = require('node:child_process');

const SCHEME = 'integra';

function declareUrlScheme(plist) {
  const buddy = (command) => execFileSync('/usr/libexec/PlistBuddy', ['-c', command, plist], { stdio: ['ignore', 'ignore', 'pipe'] });
  try { buddy('Delete :CFBundleURLTypes'); } catch { /* absent */ }
  for (const command of [
    'Add :CFBundleURLTypes array',
    'Add :CFBundleURLTypes:0 dict',
    'Add :CFBundleURLTypes:0:CFBundleURLName string com.integra.invite',
    'Add :CFBundleURLTypes:0:CFBundleTypeRole string Viewer',
    'Add :CFBundleURLTypes:0:CFBundleURLSchemes array',
    `Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string ${SCHEME}`,
  ]) buddy(command);
}

module.exports = { declareUrlScheme, SCHEME };
