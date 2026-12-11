'use strict';
// Background work can finish after the native window or its renderer is gone.
function sendToWindow(window, channel, ...args) {
  if (!window || window.isDestroyed()) return false;
  const contents = window.webContents;
  if (!contents || contents.isDestroyed()) return false;
  try { contents.send(channel, ...args); return true; }
  catch (error) {
    if (window.isDestroyed() || contents.isDestroyed()) return false;
    throw error;
  }
}
function within(promise, message, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

module.exports = { sendToWindow, within };
