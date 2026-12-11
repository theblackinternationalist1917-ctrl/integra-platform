'use strict';
function reference(value) {
  if (typeof value !== 'string' || value.length > 2000) return null;
  if (/^curriculum:[a-zA-Z0-9_-]{1,96}$/.test(value)) return value;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? value : null;
  } catch { return null; }
}
module.exports = { reference };
