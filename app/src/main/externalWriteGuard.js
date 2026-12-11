'use strict';
/* Native save dialogs can select any registered shared vault, including one that is
 * not currently open in the window. The collaboration service checks that destination. */
function externalWriteGuard(permissionFor, file, options = {}) {
  if (typeof permissionFor !== 'function') throw new Error('Write permissions are not available yet');
  const first = permissionFor(file, options);
  if (first?.allowed !== true) throw new Error(first?.reason || 'This shared file is read only');
  return () => {
    const current = permissionFor(file, { ...options, policyHash: first.policyHash });
    if (current?.allowed !== true) throw new Error(current?.reason || 'This shared file is read only');
    if (current.policyHash !== first.policyHash) throw new Error('Shared-vault permissions changed during this operation');
  };
}
module.exports = { externalWriteGuard };
