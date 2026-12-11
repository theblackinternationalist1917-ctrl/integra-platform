'use strict';
// The pinned builder has no custom AppRun option and its copier keeps an existing
// generated launcher. Adapt only its AppImage staging write, then inspect the artifact.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

async function withLinuxBuilder(out, launcher, build) {
  for (const name of ['electron-builder', 'app-builder-lib'])
    if (require(name + '/package.json').version !== '26.15.3') throw new Error('Review the Linux builder adapter before changing electron-builder');
  const extra = require('fs-extra');
  const updates = require('app-builder-lib/out/targets/differentialUpdateInfoBuilder');
  const write = extra.writeFile, blockmap = updates.appendBlockmap;
  let replaced = false;
  extra.writeFile = async function (file, data, ...args) {
    const dir = path.dirname(path.resolve(String(file)));
    if (path.basename(String(file)) === 'AppRun' && path.dirname(dir) === out && /^__appImage-x64$/.test(path.basename(dir))) {
      if (!String(data).startsWith('#!/usr/bin/env bash') || !String(data).includes('HAVE_NO_SANDBOX'))
        throw new Error('The pinned AppImage launcher changed; review the Linux adapter');
      data = fs.readFileSync(launcher); replaced = true;
    }
    return write.call(this, file, data, ...args);
  };
  // Linux releases use replacement installers. Keep ordinary update metadata, without
  // building or appending an unused differential blockmap to the AppImage.
  updates.appendBlockmap = async file => {
    const hash = crypto.createHash('sha512');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    return { size: fs.statSync(file).size, sha512: hash.digest('base64') };
  };
  try {
    const result = await build();
    if (!replaced) throw new Error('The AppImage secure launcher was not installed');
    return result;
  } finally { extra.writeFile = write; updates.appendBlockmap = blockmap; }
}
module.exports = { withLinuxBuilder };
