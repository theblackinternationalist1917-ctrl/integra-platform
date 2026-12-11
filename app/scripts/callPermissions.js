'use strict';
const { execFileSync } = require('node:child_process');
function declareCallPermissions(plist) {
  for (const [key, value] of Object.entries({ NSCameraUsageDescription: 'Use your camera when you enable video in an Integra call.',
    NSMicrophoneUsageDescription: 'Use your microphone for voice notes, AI dictation and calls.' })) {
    try { execFileSync('/usr/libexec/PlistBuddy', ['-c', `Delete :${key}`, plist], { stdio: 'ignore' }); } catch { /* absent */ }
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Add :${key} string ${value}`, plist]);
  }
}
module.exports = { declareCallPermissions };
