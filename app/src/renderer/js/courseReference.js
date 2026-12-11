import { el, field, gicon, plainError } from './goalsKit.js';
import { prose } from './goalsQuiz.js';

export function readingSections(sections) {
  const page = el('div', 'cr-sections');
  for (const section of sections) {
    const part = el('section', 'cr-section');
    part.append(el('h3', null, section.title), prose(section.body, 'cl-prose'));
    page.appendChild(part);
  }
  return page;
}

export function readingPage(item, glossary) {
  const page = el('div', 'cr-page');
  const sections = readingSections(item.sections);
  const text = el('article', 'cr-text');
  const heading = el('h2', 'cr-title', item.title);
  const side = el('aside', 'cr-sidebar');
  const contents = el('nav', 'cr-contents'), list = el('ol');
  contents.setAttribute('aria-label', 'On this page');
  for (const [index, part] of [...sections.children].entries()) {
    const target = part.firstElementChild;
    target.id = `reading-section-${index + 1}`;
    target.tabIndex = -1;
    const link = el('a', null, item.sections[index].title);
    link.href = `#${target.id}`;
    link.onclick = event => {
      event.preventDefault();
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start' });
    };
    const entry = el('li');
    entry.append(link); list.append(entry);
  }
  contents.append(el('h3', null, 'On this page'), list);
  side.append(contents);
  heading.tabIndex = -1;
  if (glossary?.length) side.append(unitGlossary(glossary));
  text.append(heading, sections);
  page.append(text, side);
  return { page, heading };
}

export function unitGlossary(terms) {
  const box = el('details', 'cr-glossary');
  const entries = el('dl');
  for (const { term, definition } of terms) {
    const pair = el('div', 'cr-entry');
    const word = el('dt'), meaning = el('dd');
    word.append(prose(term, 'cr-term'));
    meaning.append(prose(definition, 'cr-definition'));
    pair.append(word, meaning); entries.appendChild(pair);
  }
  const summary = el('summary');
  summary.append(gicon('book'), el('strong', null, 'Unit glossary'),
    el('span', 'cr-term-count', `${terms.length} ${terms.length === 1 ? 'term' : 'terms'}`), gicon('collapse'));
  box.append(summary, entries);
  return box;
}

export function editReference(host, entries, { glossary, save }) {
  const dialog = el('dialog', 'pb-dialog cr-editor');
  const rows = el('div', 'cr-editor-fields'), error = el('p', 'gw-error');
  error.setAttribute('role', 'alert');
  const [key, value] = glossary ? ['term', 'definition'] : ['title', 'body'];
  const draft = structuredClone(entries);
  const button = (text, work) => {
    const b = el('button', 'g-secondary', text);
    b.type = 'button'; b.onclick = work;
    return b;
  };
  const add = button(glossary ? 'Add term' : 'Add section', () => { draft.push({ [key]: '', [value]: '' }); draw(); rows.lastElementChild?.querySelector('input')?.focus(); });
  const cancel = button('Cancel', () => dialog.close());
  const apply = button('Save changes', async () => {
    apply.disabled = cancel.disabled = true;
    error.textContent = '';
    try { await save(draft); dialog.close(); }
    catch (e) { error.textContent = plainError(e); }
    finally { apply.disabled = cancel.disabled = false; }
  });
  apply.className = 'g-primary';
  function draw() {
    rows.replaceChildren(...draft.map((entry, i) => {
      const title = el('input', 'gw-input'), body = el('textarea', 'gw-input');
      title.value = entry[key]; title.maxLength = glossary ? 100 : 120;
      body.value = entry[value]; body.maxLength = glossary ? 1000 : 6000; body.rows = glossary ? 3 : 7;
      title.oninput = () => { entry[key] = title.value; };
      body.oninput = () => { entry[value] = body.value; };
      const row = el('section', 'cr-editor-fields');
      const remove = button('Remove', () => { draft.splice(i, 1); draw(); });
      remove.disabled = !glossary && draft.length === 1;
      row.append(field(glossary ? `Term ${i + 1}` : `Section ${i + 1} heading`, title),
        field(glossary ? 'Definition' : 'Section text', body), remove);
      return row;
    }));
    add.disabled = draft.length >= (glossary ? 24 : 12);
  }
  const heading = el('h3', null, glossary ? 'Edit unit glossary' : 'Edit reading page');
  const actions = el('div', 'gw-row');
  actions.append(apply, cancel);
  dialog.append(heading, rows, add, error, actions);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  draw(); host.append(dialog); dialog.showModal();
}
