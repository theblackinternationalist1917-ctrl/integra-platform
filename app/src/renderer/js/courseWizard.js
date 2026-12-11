/* Source-backed curriculum drafts: review an outline, write small jobs, resume confirmed work. */
import { el, field, plainError } from './goalsKit.js';
import { materialPicker } from './goalsMaterialPicker.js';
import { courseOutlineEditor } from './courseOutlineEditor.js';
import { courseImagePicker } from './courseImagePicker.js';
const LEVELS = [['school', 'Secondary school'], ['intro', 'Introductory college'], ['advanced', 'Advanced undergraduate']];
export function courseForm({ api, getFiles, footer, setBusy, done, openSettings, mode = 'fixed' }) {
  const form = el('form', 'gw-form cw-form');
  const saved = el('section', 'gw-drafts'), setup = el('fieldset', 'cw-setup'), editor = el('fieldset', 'cw-editor');
  const progress = el('p', 'gw-progress'), error = el('p', 'gw-error');
  progress.setAttribute('role', 'status'); error.setAttribute('role', 'alert');
  saved.hidden = true;
  progress.hidden = true; editor.hidden = true;
  form.append(saved, setup, editor, progress, error);
  let busy = false;
  async function work(fn) {
    if (busy) return;
    busy = true; setBusy(true); setup.disabled = true; editor.disabled = true; error.textContent = '';
    progress.textContent = 'Working…'; progress.hidden = false;
    const off = api.goals.onProgress(text => { progress.textContent = text; });
    try { await fn(); }
    catch (e) { error.textContent = plainError(e); }
    finally { off(); busy = false; setBusy(false); setup.disabled = false; editor.disabled = false; progress.hidden = true; refresh(); }
  }
  function show(record) {
    setup.hidden = true; editor.hidden = false;
    editor.replaceChildren(courseOutlineEditor(record, {
      save: outline => work(async () => { const next = await api.courses.saveOutline(record.id, record.revision, outline, false); show(next); }),
      generate: outline => work(async () => {
        const next = await api.courses.saveOutline(record.id, record.revision, outline, true);
        editor.hidden = true;
        done(await api.courses.resumeDraft(next.id));
      }),
    }));
    editor.querySelector('h3').focus();
  }
  async function refresh() {
    try {
      const rows = await api.courses.drafts();
      if (!form.isConnected) return;
      saved.replaceChildren(); saved.hidden = !rows.length;
      if (rows.length) saved.append(el('h3', null, 'Saved drafts'));
      for (const row of rows) {
        const item = el('article', 'gw-draft'); item.dataset.id = row.id;
        const info = el('div'), actions = el('div', 'cw-actions');
        info.append(el('strong', null, row.title.slice(0, 140)), el('p', 'g-hint', row.total ? `${row.completed} of ${row.total} parts saved` : 'Planning the outline'));
        if (row.error) info.append(el('p', 'gw-error', row.error));
        const open = el('button', 'g-secondary', row.status === 'saved' ? 'Open course' : row.status === 'outline' ? 'Review outline' : 'Resume writing');
        open.type = 'button'; open.disabled = row.status === 'running';
        open.onclick = () => work(async () => {
          if (row.status === 'outline') show(await api.courses.openDraft(row.id));
          else done(await api.courses.resumeDraft(row.id));
        });
        const discard = el('button', 'g-link', row.status === 'saved' ? 'Dismiss' : 'Discard draft'); discard.type = 'button';
        discard.disabled = row.status === 'running'; discard.onclick = () => work(async () => { await api.courses.discardDraft(row.id); setup.hidden = false; editor.hidden = true; });
        actions.append(open, discard); item.append(info, actions); saved.append(item);
      }
    } catch (e) { saved.hidden = false; saved.replaceChildren(el('p', 'gw-error', plainError(e))); }
  }
  setup.append(el('p', 'g-hint', 'Checking the writing model…'));
  api.courses.available().then(status => {
    if (!status.ok) {
      const settings = el('button', 'g-secondary', 'Open Settings → AI'); settings.type = 'button'; settings.onclick = openSettings;
      setup.replaceChildren(el('p', 'g-hint', status.reason), settings); return;
    }
    const request = el('textarea', 'gw-input'); request.rows = 5; request.maxLength = 8000;
    request.placeholder = 'What should the learner understand and be able to do?';
    const material = materialPicker({ api, getFiles });
    const images = courseImagePicker();
    const select = (rows, chosen) => { const s = el('select', 'gw-select'); for (const [value, label] of rows) { const o = el('option', null, label); o.value = value; o.selected = value === chosen; s.append(o); } return s; };
    const counts = (min, max) => Array.from({ length: max - min + 1 }, (_, i) => [min + i, String(min + i)]);
    const level = select(LEVELS, 'intro'), units = select(counts(2, 20), 4);
    const lessons = select(counts(1, 12), 5), readings = select(counts(0, 4), 1);
    const mark = select([50, 60, 70, 80, 90].map(n => [n, `${n}%`]), 70);
    const figures = el('input'); figures.type = 'checkbox'; figures.disabled = status.compactOnly;
    const figureLabel = field('Interactive figures', figures, status.compactOnly ? 'Requires a more capable writing model.' : undefined);
    const animations = el('input'); animations.type = 'checkbox';
    const animationLabel = field('Animated graphics', animations, 'Use a capable writing model.');
    const glossary = el('input'); glossary.type = 'checkbox'; glossary.checked = true;
    const glossaryLabel = field('Unit glossaries', glossary);
    for (const option of [figureLabel, animationLabel, glossaryLabel]) option.classList.add('cw-option');
    const layout = el('div', 'cw-setup-grid');
    const brief = el('section', 'cw-panel'), structure = el('section', 'cw-panel');
    const sources = el('details', 'cw-disclosure'), art = el('details', 'cw-disclosure');
    sources.append(el('summary', null, 'Source material'), field('Notes and files', material.drop, 'Uses relevant passages from a saved snapshot.'), material.chips, images.root);
    brief.append(el('h3', null, 'Course brief'),
      field('What should the course cover?', request), field('Learner level', level), sources);
    const depth = el('div', 'cw-counts');
    depth.append(field('Units', units), field('Practice pass mark', mark), field('Lessons per unit', lessons), field('Reading pages per unit', readings));
    art.append(el('summary', null, 'Illustration options'), figureLabel, animationLabel);
    structure.append(el('h3', null, 'Course structure'), depth, glossaryLabel, art);
    layout.append(brief, structure);
    const go = el('button', 'g-primary', 'Plan the curriculum'); go.type = 'submit';
    setup.replaceChildren(el('p', 'cw-mode-note', mode === 'dynamic'
      ? 'Choose which lessons AI teaches when you review the outline.'
      : 'Write the course in advance so students can study without AI.'), layout, footer(go, `Writing model · ${status.model}`));
    form.run = () => work(async () => {
      if (!request.value.trim()) { request.focus(); return; }
      if (material.reading() || images.reading()) throw new Error('A source file is still being read');
      show(await api.courses.prepare({ mode, request: request.value.trim(), sources: material.sources(), level: level.value,
        units: Number(units.value), lessonsPerUnit: Number(lessons.value), readingPages: Number(readings.value), glossary: glossary.checked,
        passMark: Number(mark.value), figures: figures.checked, animations: animations.checked, images: images.images() }));
    });
  }).catch(e => { error.textContent = plainError(e); });
  form.addEventListener('submit', e => { e.preventDefault(); if (!setup.hidden) form.run?.(); });
  refresh(); return form;
}
