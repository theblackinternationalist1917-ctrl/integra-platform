'use strict';
/*
 * The address of anything that is not a vault file: integra://open/<kind>/<id>[/<sub>/<subId>][#anchor][?vault=<id>].
 *
 * Read from text that may come from anywhere (a received note, a mail, another app through the OS
 * handler), so every part is checked against a strict shape and anything else is refused: an
 * unknown kind, an odd character or an overlong id is simply not a reference.
 */

const SHAPES = {
  plan: { id: /^[a-z0-9]{4,16}$/, subs: { card: /^[a-z0-9]{4,16}$/ } },
  course: { id: /^[A-Za-z0-9_-]{1,96}$/, subs: { unit: /^[1-9]\d{0,2}$/, step: /^[1-9]\d{0,2}$/ } },
  quicknote: { id: /^[0-9a-f]{16}$/, subs: {} },
  mail: { id: /^[A-Za-z0-9_-]{1,96}$/, subs: { msg: /^[A-Za-z0-9_-]{1,400}$/, thread: /^[A-Za-z0-9_-]{1,400}$/ } },
  chat: { id: /^[A-Za-z0-9_-]{1,96}$/, subs: { msg: /^[A-Za-z0-9_-]{1,96}$/, group: /^[A-Za-z0-9_-]{1,96}$/, dm: /^[A-Za-z0-9_-]{1,96}$/ } },
  person: { id: /^[A-Za-z0-9_-]{1,96}$/, subs: {}, tail: /^[A-Za-z0-9_-]{1,200}$/ },
};
const VAULT = /^[A-Za-z0-9_-]{1,96}$/;
const ANCHOR = /^[\w=:.,!-]{1,200}$/;
const MAX = 1200;

/** `integra://open/plan/ab12/card/c1` → `{ kind, id, path: [['card','c1']], anchor, vault }`, or null. */
function parseRef(text) {
  if (typeof text !== 'string' || text.length > MAX || !text.startsWith('integra://open/')) return null;
  let url;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== 'integra:' || url.hostname !== 'open' || url.username || url.password) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  const shape = SHAPES[parts[0]];
  if (!shape || !shape.id.test(parts[1] || '')) return null;
  const rest = parts.slice(2), path = [];
  if (shape.tail && rest.length === 1 && shape.tail.test(rest[0])) return finish(parts[0], parts[1], [['', rest[0]]], url);
  if (rest.length % 2) return null;
  for (let i = 0; i < rest.length; i += 2) {
    if (!shape.subs[rest[i]]?.test(rest[i + 1]) || path.some(([k]) => k === rest[i])) return null;
    path.push([rest[i], rest[i + 1]]);
  }
  return finish(parts[0], parts[1], path, url);
}

function finish(kind, id, path, url) {
  const anchor = decodeURIComponent(url.hash.slice(1));
  const vault = url.searchParams.get('vault');
  if (anchor && !ANCHOR.test(anchor)) return null;
  if (vault !== null && !VAULT.test(vault)) return null;
  return { kind, id, path, sub: Object.fromEntries(path.filter(([k]) => k)), anchor: anchor || null, vault };
}

/** The reverse: a ref from parts, for the picker and the assistant. */
function refUri(kind, id, path = [], { anchor, vault } = {}) {
  const tail = path.flat().filter(Boolean).map(encodeURIComponent).join('/');
  const uri = `integra://open/${kind}/${encodeURIComponent(id)}${tail ? '/' + tail : ''}`
    + (anchor ? '#' + encodeURIComponent(anchor) : '') + (vault ? '?vault=' + encodeURIComponent(vault) : '');
  return parseRef(uri) ? uri : null;
}

module.exports = { parseRef, refUri };
