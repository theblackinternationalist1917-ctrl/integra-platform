/*
 * Shared zero-dependency DOM and IPC-error helpers for renderer modules.
 */

const IPC_PREFIX = /^Error invoking remote method '[^']+': (Error: )?/;

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** An IPC error as a person should read it, without Electron's "Error invoking remote method" wrapper. */
export function plainError(error) {
  return String(error?.message || error || '').replace(IPC_PREFIX, '');
}
