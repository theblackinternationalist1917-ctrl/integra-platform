import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { isRemote } from './collabEditor.js';

/** Read-only still accepts the authoritative replica's remote changes. */
export function permissionExtensions(writable, external) {
  return writable ? [] : [
    EditorView.editable.of(false), EditorState.readOnly.of(true),
    EditorState.changeFilter.of(tr => Boolean(tr.annotation(external)) || isRemote(tr)),
  ];
}

/** A separate node preserves the editor's decorative page ornaments. */
export function permissionNotice(editorDom) {
  const node = document.createElement('div');
  node.className = 'editor-permission';
  node.setAttribute('role', 'status');
  editorDom.before(node);
  return (text, visible) => { node.textContent = text; node.hidden = !visible || !text; };
}
