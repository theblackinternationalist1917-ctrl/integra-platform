'use strict';
const crypto = require('node:crypto');
const PATH_POLICY = 2, COMPONENT_BYTES = 255, PATH_BYTES = 1024;
const device = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?: *\.| *$)/i;
const forbidden = /[<>"|?*]/g;
const bytes = value => Buffer.byteLength(value, 'utf8');
const foldName = value => value.normalize('NFC').toUpperCase().toLowerCase().normalize('NFC');
const digest = value => crypto.createHash('sha256').update(foldName(value)).digest('hex').slice(0, 16);
const portableComponent = part => bytes(part) <= COMPONENT_BYTES && part.length <= 255
  && !/[<>"|?*]/.test(part) && !part.endsWith('.') && !device.test(part);
function fit(stem, suffix, extension, limit) {
  const chars = [...stem];
  while (chars.length && (bytes(chars.join('') + suffix + extension) > limit || (chars.join('') + suffix + extension).length > 255)) chars.pop();
  return `${chars.join('') || 'file'}${suffix}${extension}`;
}
function component(part, leaf = false) {
  if (portableComponent(part)) return part;
  const at = leaf ? part.lastIndexOf('.') : -1, extension = at > 0 ? part.slice(at) : '';
  let stem = (extension ? part.slice(0, at) : part).replace(forbidden, '_').replace(/[. ]+$/, '');
  if (device.test(stem)) stem = `_${stem}`;
  return fit(stem, `~${digest(part)}`, extension, COMPONENT_BYTES);
}
function portableName(value, leaf = true) {
  const normal = value.normalize('NFC'), parts = normal.split('/');
  const result = parts.map((part, i) => component(part, leaf && i === parts.length - 1)).join('/');
  if (bytes(result) <= PATH_BYTES && result.length <= 1024) return result;
  const last = parts.at(-1), at = leaf ? last.lastIndexOf('.') : -1, extension = at > 0 ? last.slice(at) : '';
  return `Shared files/${digest(normal)}${extension}`;
}
function suffixedPath(rel, label) {
  const safe = portableName(rel), slash = safe.lastIndexOf('/'), dot = safe.lastIndexOf('.');
  const parent = safe.slice(0, slash + 1), extension = dot > slash ? safe.slice(dot) : '', stem = safe.slice(slash + 1, extension ? dot : undefined);
  const limit = Math.min(COMPONENT_BYTES, PATH_BYTES - bytes(parent));
  const suffix = ` (${label})`;
  const chosen = `${parent}${fit(stem, suffix, extension, limit)}`;
  return bytes(chosen) <= PATH_BYTES ? chosen : `Shared files/${digest(rel)}${suffix}${extension}`;
}
module.exports = { foldName, PATH_POLICY, COMPONENT_BYTES, PATH_BYTES, bytes, portableComponent, portableName, suffixedPath };
