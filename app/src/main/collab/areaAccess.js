'use strict';
/*
 * Who may read a path, asked of the vault's signed policy (areas.js). One gate for everything that reads a shared
 * vault's files on someone's behalf — the assistant's host calls, a Vault AI answer for another member (plan 03 §5.4,
 * point 9): they ask here, for the requester's device, before any note is opened. Outside every area, anyone admitted may read.
 */
const areas = require('./areas');
const { personOf } = require('./groups');

/** `shared`: a running shared vault (permissions, roster, docs.index). The gate reads the current policy each time. */
function gateFor(shared) {
  const ctx = () => areas.contextOf(shared.permissions, shared.docs.index, shared.roster.list(), (d) => shared.permissions.isAdmin(d));
  const every = () => areas.everyoneOf(shared.roster.list())();
  const personOfDevice = (device) => { const e = shared.roster.entry(device); return e ? personOf(e) : null; };
  /** 'write', 'read' or null for a requester's device and a vault-relative path; null also for a device not admitted. */
  function accessTo(device, rel) {
    const person = personOfDevice(device);
    if (!person) return null;
    const area = areas.areaFor(shared.permissions.areas, rel);
    return area ? areas.accessOf(area, person, ctx(), every) : 'write';
  }
  const canRead = (device, rel) => accessTo(device, rel) !== null;
  function assertReadable(device, rel) {
    if (!canRead(device, rel)) throw new Error('That note is not available to this person');
  }
  /** The paths of `list` this requester may read. */
  const filter = (device, list) => list.filter((rel) => canRead(device, rel));
  return { accessTo, canRead, assertReadable, filter };
}

module.exports = { gateFor };
