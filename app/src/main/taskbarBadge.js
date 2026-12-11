'use strict';
/**
 * The overdue count where Windows shows such things: an overlay on the taskbar button, in place
 * of macOS's dock badge. Drawn here as a crimson dot (Integra's red) so no image file is needed;
 * the count itself is the overlay's accessible description.
 */
const SIZE = 16;
let dot = null;

function crimsonDot(nativeImage) {
  if (dot) return dot;
  const pixels = Buffer.alloc(SIZE * SIZE * 4);
  const c = (SIZE - 1) / 2, r = SIZE / 2 - 1;
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const d = Math.hypot(x - c, y - c), alpha = Math.max(0, Math.min(1, r - d + 0.5));
    const i = (y * SIZE + x) * 4;
    pixels[i] = 0x2a; pixels[i + 1] = 0x22; pixels[i + 2] = 0xa8; pixels[i + 3] = Math.round(alpha * 255); // BGRA
  }
  dot = nativeImage.createFromBitmap(pixels, { width: SIZE, height: SIZE });
  return dot;
}

function setTaskbarBadge(windows, count, nativeImage = require('electron').nativeImage) {
  const label = count ? `${count} overdue` : '';
  for (const win of windows) {
    if (!win || win.isDestroyed()) continue;
    win.setOverlayIcon(count ? crimsonDot(nativeImage) : null, label);
  }
}
module.exports = { setTaskbarBadge };
