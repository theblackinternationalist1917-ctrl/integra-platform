// Primitive workflow contract assertions, shared by contracts.js and board.js without cycles.
export const ID = /^[a-zA-Z0-9_-]{1,96}$/;
export const HASH = /^[0-9a-f]{64}$/;
export function assert(ok, message = 'Invalid workflow contract') { if (!ok) throw new Error(message); }
export function exact(value, fields, optional = []) {
  assert(value && Object.getPrototypeOf(value) === Object.prototype);
  assert(fields.every(k => Object.hasOwn(value, k)) && Object.keys(value).every(k => [...fields, ...optional].includes(k)));
}
export const id = value => assert(typeof value === 'string' && ID.test(value) && !Object.hasOwn(Object.prototype, value) && value !== 'prototype');
export const revision = value => assert(Number.isSafeInteger(value) && value >= 0);
export const text = (value, max = 20000) => assert(typeof value === 'string' && value.length <= max);
export function unique(list, key = v => v, max = 1000) {
  assert(Array.isArray(list) && list.length <= max && new Set(list.map(key)).size === list.length);
}
