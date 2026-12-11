'use strict';
// Edit only an existing text document; files and revision remain bound to the signed resource.
async function editDocument(networks, id, input) {
  if (!input || typeof input !== 'object' || Object.keys(input).some(k => !['id','revision','path','content','title'].includes(k)) || typeof input.content !== 'string' || Buffer.byteLength(input.content) > 1024 * 1024) throw new Error('Choose a text document smaller than 1 MB');
  const item = await networks.resource(id, input.id);
  if (item.revision !== input.revision) throw new Error('This document changed; reopen it before saving');
  if (!['work','document-template'].includes(item.kind) || !/\.(md|markdown|txt)$/i.test(input.path || '') || !item.files.some(f => f.path === input.path)) throw new Error('Choose an existing text document');
  return networks.save(id, { ...item, id: input.id, title: input.title, files: item.files.map(f => f.path === input.path ? { path: f.path, base64: Buffer.from(input.content).toString('base64') } : f) });
}
async function readDocument(networks, id, resource, path) {
  const item = await networks.resource(id, resource), file = item.files.find(f => f.path === path);
  if (!file || !['work', 'document-template'].includes(item.kind) || !/\.(md|markdown|txt)$/i.test(path)) throw new Error('Choose an existing text document');
  const bytes = Buffer.from(file.base64, 'base64');
  if (bytes.length > 1024 * 1024) throw new Error('Open documents larger than 1 MB in the workspace editor');
  return { path, text: bytes.toString('utf8') };
}
module.exports = { editDocument, readDocument };
