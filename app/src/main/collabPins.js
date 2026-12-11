'use strict';
/*
 * General Pins in the shared vault the window has open (collab/groupPins.js): their paths, who may
 * pin and unpin, pinning and unpinning, and a `collab:pins` nudge when they change. Paths are
 * resolved here, against the vault's own layout, so the window never handles a file id.
 * The window reaches these through pins.js, which keeps a local vault's General Pins itself.
 */
const groupPins = require('./collab/groupPins');
const { cleanPath, pathKey } = require('./collab/paths');
const { writeBlock } = require('./collab/writeBlock');
const { sendToWindow } = require('./windowEvents');

/** Why this computer may not change the vault's pins right now, or ''. */
const blocked = (shared) => writeBlock(shared, 'This shared vault is locked, so its pins cannot change');

function state(shared) {
  const layout = shared.docs.layout();
  const pins = groupPins.readPins(shared.docs.index)
    .filter((pin) => layout.has(pin.id))
    .map((pin) => ({ path: layout.get(pin.id), by: pin.by, at: pin.at }));
  const admin = shared.permissions.isAdmin();
  return { pins, name: groupPins.readTitle(shared.docs.index), canPin: admin || shared.permissions.memberPins, canUnpin: admin, canRename: admin, blocked: blocked(shared) };
}

function sharedPins({ service, current, getWindow, showing }) {
  /** The open vault's pins: `{pins, name, canPin, canUnpin, canRename, blocked}`, or null when it is not a shared vault. */
  async function read() {
    const cur = await current();
    return cur ? state(cur.shared) : null;
  }

  /** Pins or unpins `relPath` for everyone; null when the vault is not shared. */
  async function set(relPath, on) {
    const rel = cleanPath(relPath);
    if (!rel) throw new Error('Choose a note');
    const cur = await current();
    if (!cur) return null;
    const { shared } = cur, why = blocked(shared);
    if (why) throw new Error(why);
    const fileId = shared.docs.byPath().get(pathKey(rel));
    if (!fileId) throw new Error('This note has not reached the shared vault yet');
    if (on === true) {
      // Checked here as well as by every member, so a refused pin never reaches the index.
      if (!state(shared).canPin) throw new Error('Only the creator or an administrator can pin a note for everyone');
      const { alias } = await service.registry.read();
      groupPins.pin(shared.docs.index, fileId, { by: alias, live: new Set(shared.docs.live().map(([id]) => id)) });
    } else {
      // Checked here as well as by every member, so a refused unpin never reaches the index.
      if (!shared.permissions.isAdmin()) throw new Error('Only the creator or an administrator can unpin a note for everyone');
      groupPins.unpin(shared.docs.index, fileId);
    }
    return state(shared);
  }

  /** Tells the window when the pins it shows changed — a burst of index updates is one nudge. */
  const last = new WeakMap(), timers = new WeakMap();
  function wire(shared) {
    const nudge = () => {
      clearTimeout(timers.get(shared));
      timers.set(shared, setTimeout(() => {
        if (!showing(shared) || !shared.docs?.index) return;
        const sign = JSON.stringify(state(shared));
        if (sign === last.get(shared)) return;
        last.set(shared, sign);
        sendToWindow(getWindow(), 'collab:pins');
      }, 100));
      timers.get(shared).unref?.();
    };
    shared.on('doc', (docId) => { if (docId === 'index') nudge(); });
    shared.on('permission', nudge);
  }
  /** Renames General Pins for everyone ('' for the usual name); null when the vault is not shared. */
  async function rename(name) {
    const cur = await current();
    if (!cur) return null;
    const why = blocked(cur.shared);
    if (why) throw new Error(why);
    // Checked here as well as by every member, so a refused name never reaches the index.
    if (!cur.shared.permissions.isAdmin()) throw new Error('Only the creator or an administrator can rename General Pins');
    groupPins.rename(cur.shared.docs.index, name);
    return state(cur.shared);
  }

  return { read, set, rename, wire };
}

module.exports = { sharedPins };
