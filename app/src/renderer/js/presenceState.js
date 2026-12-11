/*
 * Presence from other members, made safe to draw.
 *
 * A member's presence arrives over the network, so nothing in it is used as it came: the
 * name loses control and direction characters and is shown only as text; the colour is an
 * index into Integra's own palette (the cursor library writes colours into a style
 * attribute, and a colour string from a stranger could carry any CSS); cursor positions are
 * rebuilt field by field.
 */

/** Eight inks that read on Paper and on Dark: Integra's crimson first, then muted hues. */
export const PALETTE = ['#b0413e', '#2f6f8f', '#5b7f3a', '#8a5a9e', '#c07a2c', '#3f8f86', '#a0526f', '#6b6f2a'];

export const colorOf = (index) => PALETTE[Number.isInteger(index) && index >= 0 ? index % PALETTE.length : 0];
export const lightOf = (index) => `${colorOf(index)}33`;

const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const HAS_UNSAFE = new RegExp(UNSAFE.source); // not global: `.test` keeps no state between calls

export function cleanName(value, max = 40) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFC').replace(UNSAFE, '').replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

export function initials(name) {
  const words = cleanName(name).split(' ').filter(Boolean);
  return ((words[0]?.[0] || '?') + (words[1]?.[0] || '')).toUpperCase();
}

const id = (x) => (x && Number.isSafeInteger(x.client) && Number.isSafeInteger(x.clock) ? { client: x.client, clock: x.clock } : null);

function position(p) {
  if (!p || typeof p !== 'object') return null;
  const out = {
    type: id(p.type),
    tname: typeof p.tname === 'string' && p.tname.length <= 64 ? p.tname : null,
    item: id(p.item),
    assoc: Number.isSafeInteger(p.assoc) ? p.assoc : 0,
  };
  return out.type || out.tname || out.item ? out : null;
}

/** A member's presence, rebuilt from scratch; null when there is nothing usable. */
export function sanitizeState(state) {
  if (!state || typeof state !== 'object' || !state.user || typeof state.user !== 'object') return null;
  const colorIndex = Number.isInteger(state.user.colorIndex) ? state.user.colorIndex : 0;
  const out = {
    user: { name: cleanName(state.user.name) || 'Someone', colorIndex, color: colorOf(colorIndex), colorLight: lightOf(colorIndex) },
    note: typeof state.note === 'string' && /^[0-9a-f]{32}$/.test(state.note) ? state.note : null,
    // Only ever compared with the file list's own paths, never drawn or opened.
    path: typeof state.path === 'string' && state.path.length <= 512 && !HAS_UNSAFE.test(state.path) ? state.path : null,
  };
  const anchor = position(state.cursor?.anchor), head = position(state.cursor?.head);
  if (anchor && head) out.cursor = { anchor, head };
  return out;
}
