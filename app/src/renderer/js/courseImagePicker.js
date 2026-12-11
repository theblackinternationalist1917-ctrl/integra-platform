/* Images are embedded once selected, so the shared course needs no paths or network access. */
import { el, field, plainError } from './goalsKit.js';
export function courseImagePicker() {
  const root = el('section', 'cw-images'), list = el('div');
  const picker = el('input'); picker.type = 'file'; picker.accept = 'image/png,image/jpeg,image/webp'; picker.multiple = true;
  picker.setAttribute('aria-label', 'Optional images for course illustrations');
  const error = el('p', 'gw-error'), rows = [];
  let reading = false;
  root.append(el('h4', null, 'Source images'), el('p', 'g-hint', 'Optional: up to three PNG, JPEG or WebP images, each under 700 KB. Describe what each shows; its image and attribution travel with the course.'), picker, list, error);
  const draw = () => {
    list.replaceChildren(...rows.map((row, i) => {
      const box = el('div', 'cw-outline-lesson'), alt = el('textarea', 'gw-input'), credit = el('input', 'gw-input');
      alt.rows = 2; alt.value = row.alt; alt.maxLength = 800; alt.oninput = () => { row.alt = alt.value; };
      credit.value = row.attribution; credit.maxLength = 400; credit.oninput = () => { row.attribution = credit.value; };
      const remove = el('button', 'g-link', 'Remove image'); remove.type = 'button'; remove.onclick = () => { rows.splice(i, 1); draw(); };
      const image = el('img', 'cv-image'); image.src = row.data; image.alt = row.title; image.style.maxHeight = '120px';
      box.append(el('strong', null, row.title), image, field('What does this image show?', alt), field('Attribution / source', credit), remove); return box;
    }));
  };
  picker.onchange = async () => {
    if (reading) return; reading = true; error.textContent = ''; picker.disabled = true;
    try {
      for (const file of picker.files) {
        if (rows.length >= 3) throw new Error('Choose at most three images');
        if (file.size > 700000) throw new Error(`${file.name} is larger than 700 KB`);
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('Choose PNG, JPEG or WebP images');
        const data = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(file); });
        rows.push({ title: file.name.slice(0, 120), alt: '', caption: '', attribution: '', data });
      }
    } catch (e) { error.textContent = plainError(e); }
    finally { draw(); reading = false; picker.disabled = false; picker.value = ''; }
  };
  return { root, reading: () => reading, images: () => {
    if (rows.some(r => !r.alt.trim())) throw new Error('Describe what each source image shows');
    return rows.map(r => ({ ...r }));
  } };
}
