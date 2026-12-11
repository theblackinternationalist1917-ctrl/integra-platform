import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pdfPermissions } from '../src/renderer/js/pdfPermissions.js';

function fixture(t) {
  const original = globalThis.MutationObserver;
  globalThis.MutationObserver = class { observe() {} };
  t.after(() => { globalThis.MutationObserver = original; });
  const forms = [{ disabled: false }], events = new Map(), calls = [];
  let permission = { writable: true, policyHash: 'first' };
  const ctx = {
    path: 'Paper.pdf', doc: {}, root: { dataset: {} },
    scroll: { querySelectorAll: () => forms, addEventListener: (name, fn) => events.set(name, fn) },
    editing: { setWritable: on => calls.push(['writable', on]) }, setStatus: text => calls.push(['status', text]),
    reader: { reload: async (...args) => calls.push(['reload', ...args]) },
    api: {
      collab: { permissions: async () => permission, onChanged() {}, onReset() {} },
      pdfFile: { read: async () => ({ bytes: new Uint8Array([1, 2, 3]), mtimeMs: 4, size: 3 }) },
    },
  };
  return { ctx, forms, events, calls, control: pdfPermissions(ctx), setPermission: value => { permission = value; } };
}

test('PDF permission changes freeze annotation tools and forms and discard the earlier annotation baseline', async t => {
  const r = fixture(t);
  await r.control.refresh(); assert.equal(r.ctx.writable, true);
  r.setPermission({ writable: false, locked: true, reason: 'Vault locked', policyHash: 'second' });
  await r.control.refresh();
  assert.equal(r.ctx.writable, false); assert.equal(r.forms[0].disabled, true);
  assert.equal(r.ctx.root.dataset.permission, 'Vault locked');
  assert.equal(r.calls.filter(call => call[0] === 'reload').length, 1);
  let stopped = 0;
  r.events.get('beforeinput')({ preventDefault() { stopped++; }, stopPropagation() { stopped++; } });
  assert.equal(stopped, 2);
  r.setPermission({ writable: true, policyHash: 'third' });
  await r.control.refresh(); assert.equal(r.forms[0].disabled, false);
});

test('PDF permission lookup failures leave writing disabled', async t => {
  const r = fixture(t);
  r.ctx.api.collab.permissions = async () => { throw new Error('unavailable'); };
  await r.control.refresh();
  assert.equal(r.ctx.writable, false); assert.equal(r.forms[0].disabled, true);
  assert.match(r.ctx.root.dataset.permission, /Cannot verify/);
});
