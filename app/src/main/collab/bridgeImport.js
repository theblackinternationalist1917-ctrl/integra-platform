'use strict';
/*
 * A file in the folder that the shared index has not seen (bridge.js `reconcile`): a note becomes
 * a document, anything else a blob. When it cannot be taken, the reason is returned, in words for
 * the file's owner — the bridge lists it in the Share panel and leaves the file exactly as it is.
 */
const { kindOf, TEXT_MAX, BLOB_MAX } = require('./paths');
const { readText, readBytes, sha } = require('./folder');
const { permissionToken, assertPermission, canChangeIndex, whyNotIndex } = require('./bridgePermissions');

/** Takes `file` into the index; returns '' when it did (or there was nothing to take), else why not. */
async function importFile(bridge, file, agree) {
  const permission = permissionToken(bridge);
  const why = whyNotIndex(bridge, [file.path], { create: true });
  if (why) return why;
  const kind = file.size > TEXT_MAX ? (kindOf(file.path) === 'text' ? null : 'blob') : kindOf(file.path);
  if (!kind) return `A note larger than ${TEXT_MAX / 1024 / 1024} MB is not shared`;
  if (kind === 'text') {
    const content = await readText(bridge.vault, file.path);
    assertPermission(bridge, permission);
    if (content === null) return '';
    if (!canChangeIndex(bridge, [file.path], { create: true })) return '';
    const fileId = bridge.docs.add(file.path, 'text', {}, 'disk');
    const doc = await bridge.docs.text(fileId);
    assertPermission(bridge, permission);
    doc.transact(() => doc.getText('body').insert(0, content), 'disk');
    await agree(fileId, file.path, content);
  } else if (file.size <= BLOB_MAX) {
    const bytes = await readBytes(bridge.vault, file.path);
    assertPermission(bridge, permission);
    if (!canChangeIndex(bridge, [file.path], { create: true })) return '';
    const fileId = bridge.docs.add(file.path, 'blob', { hash: sha(bytes), size: bytes.length }, 'disk');
    await agree(fileId, file.path, bytes);
  }
  return '';
}

module.exports = { importFile };
