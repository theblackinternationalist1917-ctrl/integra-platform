/*
 * Shared XML helpers for the office editors (.docx, .xlsx, .ods, .pptx, .odp).
 * `parseXml` refuses DOCTYPE and ENTITY declarations to prevent XML entity expansion attacks.
 */

export const escXml = (value) =>
  String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function parseXml(text) {
  if (text == null) throw new Error('a part of it is missing');
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('it declares entities, which are not supported');
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('its XML is malformed');
  return doc;
}
