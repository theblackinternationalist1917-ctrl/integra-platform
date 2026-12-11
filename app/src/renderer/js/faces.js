/*
 * Members' pictures in the window (collab/faces.js in main keeps them in each shared vault).
 *
 * `chooseFace()` asks for a picture and makes it small here, before it goes anywhere: the middle
 * square, 128 px, re-encoded as WebP — a few kilobytes, with none of the original file's details
 * (such as where a photo was taken). `faceNode()` draws a member: their picture in a circle, or
 * their initial in their colour where they have none.
 */

const SIZE = 128;
const MAX_BYTES = 16 * 1024; // collab/faces.js MAX_BYTES

/** A picture's base64 as an image address; null for anything that is not a WebP, JPEG or PNG. */
export function faceUrl(face) {
  if (typeof face !== 'string' || !face) return null;
  const type = face.startsWith('UklGR') ? 'webp' : face.startsWith('/9j/') ? 'jpeg' : face.startsWith('iVBOR') ? 'png' : null;
  return type && `data:image/${type};base64,${face}`;
}

/**
 * A member's mark: `face` (base64) in a circle, else `name`'s initial on `color` (a CSS colour).
 * `className` adds the place's own class (its size); the circle itself is `.avatar` (faces.css).
 */
export function faceNode({ face = '', name = '', color = 'var(--faint)', className = '' } = {}) {
  const node = document.createElement('span');
  node.className = `avatar${className ? ` ${className}` : ''}`;
  node.style.setProperty('--member', color);
  node.setAttribute('aria-hidden', 'true');
  const url = faceUrl(face);
  if (url) {
    const img = document.createElement('img');
    img.alt = '';
    img.draggable = false;
    img.src = url;
    node.classList.add('has-picture');
    node.append(img);
  } else {
    node.textContent = [...String(name || '?').trim()][0]?.toUpperCase() || '?';
  }
  return node;
}

/** The picture someone chose, as a File, from the system's file dialog; null if they cancel. */
function pickFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp,image/gif';
    input.addEventListener('change', () => resolve(input.files?.[0] || null), { once: true });
    input.addEventListener('cancel', () => resolve(null), { once: true });
    input.click();
  });
}

const encode = (canvas, quality) => new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));

/** A File made into a member's picture: base64 of a 128 px square WebP under 16 KB. */
export async function makeFace(file) {
  let bitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error('That picture could not be opened — choose a PNG, JPEG or WebP'); }
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, SIZE, SIZE);
  bitmap.close();
  for (const quality of [0.86, 0.75, 0.62, 0.5]) {
    const blob = await encode(canvas, quality);
    if (blob && blob.size <= MAX_BYTES) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (const b of bytes) binary += String.fromCharCode(b);
      return btoa(binary);
    }
  }
  throw new Error('That picture could not be made small enough — try another');
}

/** Asks for a picture and makes it small: its base64, or null if no picture was chosen. */
export async function chooseFace() {
  const file = await pickFile();
  return file ? makeFace(file) : null;
}
