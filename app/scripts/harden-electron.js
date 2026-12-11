'use strict';
/** Apply before signing a release. Development Electron keeps its debugging tools. */
async function hardenElectron(app, { resetSignature = false } = {}) {
  const { flipFuses, getCurrentFuseWire, FuseVersion, FuseV1Options, FuseState } = await import('@electron/fuses');
  const required = {
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
  };
  await flipFuses(app, { version: FuseVersion.V1, resetAdHocDarwinSignature: resetSignature, ...required });
  const wire = await getCurrentFuseWire(app);
  for (const key of Object.keys(required)) {
    if (wire[key] !== FuseState.DISABLE) throw new Error('Electron release fuse was not disabled: ' + key);
  }
}
module.exports = { hardenElectron };
