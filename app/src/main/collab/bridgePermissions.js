'use strict';
const { sha } = require('./folder');

function permissionToken(bridge) {
  const policy = bridge.permissions;
  if (bridge.stopped || (policy && !policy.ready)) throw new Error('Shared-vault permissions are not ready');
  return policy?.hash ?? null;
}

function assertPermission(bridge, token) {
  if (permissionToken(bridge) !== token) throw new Error('Shared-vault permissions changed during synchronization');
}

/** A stopped policy generation cancels an awaited scan; unrelated failures remain reportable. */
function permissionCancelled(bridge, error) {
  return bridge.stopped && /^Shared-vault permissions (are not ready|changed during synchronization)$/.test(error?.message);
}

function canWrite(bridge, fileId) {
  permissionToken(bridge);
  return !bridge.permissions || bridge.permissions.canWrite(fileId) === true;
}

function canChangeIndex(bridge, paths, options = {}) {
  return !whyNotIndex(bridge, paths, options);
}

/** Why the index may not take this change now, in words ('' when it may). */
function whyNotIndex(bridge, paths, options = {}) {
  permissionToken(bridge);
  if (!bridge.permissions) return '';
  try { bridge.permissions.assertIndexMutation(paths, options); return ''; }
  catch (error) { return String(error?.message || error) || 'Not permitted'; }
}

/** Keep outside edits in the app's private recovery folder, never in another shared note. */
async function recover(bridge, relPath, bytes, reason, token) {
  assertPermission(bridge, token);
  if (bytes === null || bytes === undefined) return;
  const hash = sha(bytes), key = `${relPath}:${hash}`;
  bridge.recovered ||= new Map();
  if (bridge.recovered.has(key)) return;
  if (!bridge.recover) throw new Error(`Could not preserve an outside edit to ${relPath}`);
  await bridge.recover(relPath, bytes, reason);
  assertPermission(bridge, token);
  bridge.recovered.set(key, true);
  if (bridge.recovered.size > 1024) bridge.recovered.delete(bridge.recovered.keys().next().value);
}

module.exports = { permissionToken, assertPermission, permissionCancelled, canWrite, canChangeIndex, whyNotIndex, recover };
