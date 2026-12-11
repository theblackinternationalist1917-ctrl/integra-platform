'use strict';
/*
 * Packaging and the installed updater must name the same release repository. It is private: the
 * feed is read through GitHub's REST API with a read-only token saved on this computer
 * (releaseApi.js), because an installed copy has no GitHub sign-in and electron-updater's GitHub
 * provider only speaks github.com's public web endpoints. `private: true` is also what
 * electron-builder's publish config needs to upload there.
 */
module.exports = Object.freeze({
  provider: 'github', owner: 'theblackinternationalist1917-ctrl', repo: 'integra-releases', private: true,
});
