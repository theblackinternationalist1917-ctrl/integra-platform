import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Annotation, EditorState } from '@codemirror/state';
import { ySyncAnnotation } from 'y-codemirror.next';
import { permissionFor } from '../src/renderer/js/collabPermissions.js';
import { permissionExtensions } from '../src/renderer/js/editorPermissions.js';

test('permission hints distinguish member protection, administrator editing, and universal lockdown', () => {
  const vault = { permissionsReady: true, permissions: [{ path: 'Notes/Café.md', readOnly: true }], isAdmin: false };
  assert.equal(permissionFor(null, 'Note.md').writable, true);
  assert.equal(permissionFor(vault, 'notes/CAFE\u0301.md').writable, false);
  assert.equal(permissionFor(vault, 'Different.md').writable, true);
  assert.equal(permissionFor({ ...vault, isAdmin: true }, 'Notes/Café.md').writable, true);
  assert.equal(permissionFor({ ...vault, isAdmin: true, locked: true }, 'Different.md').writable, false);
  assert.equal(permissionFor({ ...vault, permissionsReady: false, isAdmin: true }, 'Different.md').writable, false);
});

test('protected editor filters programmatic formatting and checkbox changes while allowing remote and external baselines', () => {
  const external = Annotation.define();
  const state = EditorState.create({ doc: 'baseline', extensions: permissionExtensions(false, external) });
  assert.equal(state.update({ changes: { from: 0, insert: '**' } }).newDoc.toString(), 'baseline');
  assert.equal(state.update({ changes: { from: 0, to: 1, insert: 'x' } }).newDoc.toString(), 'baseline');
  assert.equal(state.update({ changes: { from: 0, insert: 'remote ' }, annotations: ySyncAnnotation.of({}) }).newDoc.toString(), 'remote baseline');
  assert.equal(state.update({ changes: { from: 0, to: 8, insert: 'authoritative' }, annotations: external.of(true) }).newDoc.toString(), 'authoritative');
  assert.equal(state.facet(EditorState.readOnly), true);
});
