'use strict';
/*
 * Derives the brand assets from `assets/brand/logo.png`.
 *
 *   npm run brand
 *
 * Run once, when the logo changes. Not part of the app, and not a dependency: it runs
 * under the Electron that is already installed, using `nativeImage` for both decoding and
 * encoding, so nothing new has to be added to build an icon.
 *
 * It produces two things from the one original:
 *
 *   logo-mask.png   the mark as an alpha mask, cropped to its own bounds.
 *                   Used with CSS `mask-image` over `background: currentColor`, which
 *                   gives the mark in whatever colour it sits in — white on the dark
 *                   palettes, ink on parchment — from a single file. The source is white
 *                   on solid black with no alpha, so used directly it would put a black
 *                   square on a cream background.
 *
 *   icon.iconset/   the sizes macOS wants, and icon.icns made from them by `iconutil`.
 *                   The white mark on a transparent ground — the black square is gone, so
 *                   the Dock shows the ring and the integral alone, cropped so the mark
 *                   fills most of the icon and holds its own beside other apps.
 */

const { app, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const BRAND = path.resolve(__dirname, '..', 'assets', 'brand');
const SRC = path.join(BRAND, 'logo.png');

/** Anything at or below this is background. The source is a hard black, so this is slack. */
const BLACK = 24;
/** How dark the icon's shadow is at its densest, 0–1. Faint: it is there to be felt. */
const SHADOW = 0.42;

/** `mark` (0–1 per pixel) blurred by three box passes and shifted down, scaled to SHADOW. */
function shadowOf(mark, size) {
  const radius = Math.max(1, Math.round(size * 0.022));
  const drop = Math.round(size * 0.012);
  let a = Float32Array.from(mark);
  let b = new Float32Array(a.length);
  const pass = (from, to, horizontal) => {
    for (let line = 0; line < size; line += 1) {
      let sum = 0;
      const at = (k) => (horizontal ? line * size + k : k * size + line);
      for (let k = -radius; k <= radius; k += 1) sum += k >= 0 && k < size ? from[at(k)] : 0;
      for (let k = 0; k < size; k += 1) {
        to[at(k)] = sum / (radius * 2 + 1);
        const out = k - radius;
        const inn = k + radius + 1;
        if (out >= 0) sum -= from[at(out)];
        if (inn < size) sum += from[at(inn)];
      }
    }
  };
  for (let n = 0; n < 3; n += 1) { pass(a, b, true); pass(b, a, false); }
  const out = new Float32Array(a.length);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const from = y - drop;
      out[y * size + x] = from >= 0 ? Math.min(1, a[from * size + x] * 1.6) * SHADOW : 0;
    }
  }
  return out;
}

/*
 * The UI mark, made exactly symmetric. The original is drawn by hand: its integral sits 12.5px
 * (of 740) left of the ring's centre and its right bar is 4px shorter than its left, which at
 * the status bar's 36px reads as a mark leaning left of the page's axis below and above it.
 *
 * Nothing is redrawn or resampled. The ring's left half is mirrored onto its right about the
 * ring's own axis, and the integral is moved whole by whole pixels until its box is centred in
 * the ring. `glyph` marks the integral (the flood fill above); its faint anti-aliased fringe
 * falls outside the fill, so the integral is taken as everything within FRINGE of it — the ring
 * is a hundred pixels away at its nearest.
 */
const FRINGE = 3;
function symmetric(mask, glyph, width, height, ring) {
  const near = new Uint8Array(width * height);
  let gMinX = width, gMaxX = -1, gMinY = height, gMaxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!glyph[y * width + x]) continue;
      gMinX = Math.min(gMinX, x); gMaxX = Math.max(gMaxX, x);
      gMinY = Math.min(gMinY, y); gMaxY = Math.max(gMaxY, y);
      for (let dy = -FRINGE; dy <= FRINGE; dy += 1) {
        for (let dx = -FRINGE; dx <= FRINGE; dx += 1) {
          const nx = x + dx, ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < width && ny < height) near[ny * width + nx] = 1;
        }
      }
    }
  }
  const twiceAxis = ring.minX + ring.maxX; // mirror of x is twiceAxis - x: whole pixels either way
  const shiftX = Math.round((twiceAxis - gMinX - gMaxX) / 2);
  const shiftY = Math.round((ring.minY + ring.maxY - gMinY - gMaxY) / 2);
  const out = Buffer.alloc(mask.length);
  for (let i = 0; i < out.length; i += 4) { out[i] = out[i + 1] = out[i + 2] = 255; }
  const put = (x, y, a) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 4 + 3;
    out[i] = Math.max(out[i], a);
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      const a = mask[p * 4 + 3];
      if (near[p]) put(x + shiftX, y + shiftY, a);
      else if (2 * x <= twiceAxis) { put(x, y, a); put(twiceAxis - x, y, a); }
    }
  }
  console.log(`  symmetric: ring mirrored about x=${twiceAxis / 2}, integral moved ${shiftX},${shiftY}`);
  return out;
}

/** macOS reads these names; anything else is ignored by `iconutil`. */
const ICON_SIZES = [16, 32, 64, 128, 256, 512, 1024];

function fail(msg) {
  console.error(`  ✗ ${msg}`);
  app.exit(1);
}

app.whenReady().then(() => {
  if (!fs.existsSync(SRC)) fail(`no logo at ${path.relative(process.cwd(), SRC)}`);

  const source = nativeImage.createFromPath(SRC);
  const { width, height } = source.getSize();
  if (!width) fail('the logo could not be decoded');
  console.log(`  source ${width}×${height}`);

  // BGRA, row-major. Electron hands back premultiplied bytes; the source has no alpha, so
  // the colour channels are the luminance we want and nothing needs unpremultiplying.
  const bmp = source.toBitmap();

  // --- the mask ---------------------------------------------------------------------
  // Alpha becomes the mark's own luminance, so an anti-aliased edge stays anti-aliased
  // rather than turning into a hard cut. Colour is set to white and then never used: CSS
  // paints through the alpha with `currentColor`.
  let minX = width, minY = height, maxX = -1, maxY = -1;
  const mask = Buffer.alloc(bmp.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const luma = (bmp[i + 2] * 0.299 + bmp[i + 1] * 0.587 + bmp[i] * 0.114) | 0;
      mask[i] = 255;
      mask[i + 1] = 255;
      mask[i + 2] = 255;
      mask[i + 3] = luma;
      if (luma > BLACK) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) fail('the logo is entirely background — nothing to mask');

  // --- the glyph alone -----------------------------------------------------------------
  // The integral and the ring do not touch, so the glyph is simply the connected component
  // nearest the centre. Found by flood fill rather than by a hardcoded crop, so it still
  // works if the mark is ever redrawn at a different size or proportion.
  const seen = new Uint8Array(width * height);
  const lit = (x, y) => mask[(y * width + x) * 4 + 3] > BLACK;

  // Start from the lit pixel closest to the centre — the stem of the integral passes
  // through the middle, the ring does not.
  const cx = (width / 2) | 0;
  const cy = (height / 2) | 0;
  let seed = null;
  for (let r = 0; r < Math.max(width, height) / 2 && !seed; r += 1) {
    for (let dx = -r; dx <= r && !seed; dx += 1) {
      for (const dy of [-r, r]) {
        const x = cx + dx;
        const y = cy + dy;
        if (x >= 0 && y >= 0 && x < width && y < height && lit(x, y)) { seed = [x, y]; break; }
      }
    }
    for (let dy = -r; dy <= r && !seed; dy += 1) {
      for (const dx of [-r, r]) {
        const x = cx + dx;
        const y = cy + dy;
        if (x >= 0 && y >= 0 && x < width && y < height && lit(x, y)) { seed = [x, y]; break; }
      }
    }
  }
  if (!seed) fail('no lit pixel found near the centre — is the mark centred?');

  const glyph = Buffer.alloc(bmp.length);
  let gMinX = width, gMinY = height, gMaxX = -1, gMaxY = -1;
  // Iterative, not recursive: a 1254x1254 fill overflows the stack as recursion.
  const stack = [seed];
  seen[seed[1] * width + seed[0]] = 1;
  while (stack.length) {
    const [x, y] = stack.pop();
    const i = (y * width + x) * 4;
    glyph[i] = 255; glyph[i + 1] = 255; glyph[i + 2] = 255; glyph[i + 3] = mask[i + 3];
    if (x < gMinX) gMinX = x;
    if (x > gMaxX) gMaxX = x;
    if (y < gMinY) gMinY = y;
    if (y > gMaxY) gMaxY = y;
    for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const k = ny * width + nx;
      if (seen[k] || !lit(nx, ny)) continue;
      seen[k] = 1;
      stack.push([nx, ny]);
    }
  }

  const glyphImage = nativeImage.createFromBitmap(glyph, { width, height }).crop({
    x: Math.max(0, gMinX - 1),
    y: Math.max(0, gMinY - 1),
    width: gMaxX - gMinX + 3,
    height: gMaxY - gMinY + 3,
  });
  fs.writeFileSync(path.join(BRAND, 'glyph-mask.png'), glyphImage.toPNG());
  console.log(`  glyph-mask.png ${gMaxX - gMinX + 3}x${gMaxY - gMinY + 3}  (the integral alone)`);

  const full = nativeImage.createFromBitmap(symmetric(mask, seen, width, height, { minX, maxX, minY, maxY }), { width, height });
  // One pixel of margin so the outermost anti-aliased row is not clipped flat.
  const pad = 1;
  const crop = {
    x: Math.max(0, minX - pad),
    y: Math.max(0, minY - pad),
    width: Math.min(width, maxX - minX + 1 + pad * 2),
    height: Math.min(height, maxY - minY + 1 + pad * 2),
  };
  const cropped = full.crop(crop);
  fs.writeFileSync(path.join(BRAND, 'logo-mask.png'), cropped.toPNG());
  console.log(`  logo-mask.png  ${crop.width}×${crop.height}  (cropped from ${width}×${height})`);

  // --- the iconset -------------------------------------------------------------------
  // With no square behind it, the original's padding only made the mark small in the Dock:
  // the icon is cropped to the mark, which fills FILL of it, centred.
  const FILL = 0.86;
  const side = Math.min(width, height, Math.round(Math.max(maxX - minX, maxY - minY) / FILL));
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const square = {
    x: Math.round(Math.min(Math.max(0, midX - side / 2), width - side)),
    y: Math.round(Math.min(Math.max(0, midY - side / 2), height - side)),
    width: side,
    height: side,
  };
  const framed = source.crop(square);
  const iconset = path.join(BRAND, 'icon.iconset');
  fs.rmSync(iconset, { recursive: true, force: true });
  fs.mkdirSync(iconset, { recursive: true });
  for (const size of ICON_SIZES) {
    // Resized opaque, then made transparent: resizing an image that already has alpha loses
    // it here. White at alpha `a`, premultiplied, is all four channels at `a` — the mark's
    // own luminance, so its anti-aliased edges fade into the Dock rather than into black.
    const opaque = framed.resize({ width: size, height: size, quality: 'best' }).toBitmap();
    const mark = new Float32Array(size * size);
    for (let p = 0; p < mark.length; p += 1) {
      const i = p * 4;
      mark[p] = (opaque[i + 2] * 0.299 + opaque[i + 1] * 0.587 + opaque[i] * 0.114) / 255;
    }
    // A faint shadow: the mark's own shape, blurred, a touch lower, in black at SHADOW
    // strength — so the white mark still reads on a light Dock or a light desktop.
    const shade = shadowOf(mark, size);
    const clear = Buffer.alloc(opaque.length);
    for (let p = 0; p < mark.length; p += 1) {
      const a = mark[p];
      const alpha = a + shade[p] * (1 - a);
      const i = p * 4;
      // Premultiplied: white contributes its alpha to each colour; black contributes nothing.
      clear[i] = clear[i + 1] = clear[i + 2] = Math.round(a * 255);
      clear[i + 3] = Math.round(alpha * 255);
    }
    const resized = nativeImage.createFromBitmap(clear, { width: size, height: size });
    fs.writeFileSync(path.join(iconset, `icon_${size}x${size}.png`), resized.toPNG());
    // The @2x of the next size down is the same pixels under a different name, which is
    // what iconutil expects rather than a genuinely different rendering.
    const half = size / 2;
    if (ICON_SIZES.includes(half)) {
      fs.writeFileSync(path.join(iconset, `icon_${half}x${half}@2x.png`), resized.toPNG());
    }
  }
  console.log(`  icon.iconset/  ${ICON_SIZES.length} sizes`);
  // Made here rather than left as a step to remember: the .icns went stale once already.
  require('node:child_process').execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', path.join(BRAND, 'icon.icns')]);
  console.log('  icon.icns');

  app.exit(0);
});
