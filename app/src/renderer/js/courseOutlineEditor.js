/* Outline editing happens before generation. Jobs only start after this version is approved. */
import { el, field, gicon } from './goalsKit.js';
import { COURSE_LIMITS } from './courseFormat.js';

export function courseOutlineEditor(record, { save, generate }) {
  const draft = structuredClone(record.outline);
  const root = el('section', 'cw-outline');
  const dynamic = record.mode === 'dynamic';
  const expanded = record.expanded;
  const openRows = new WeakSet();
  let selected = 0;
  let rows = new Map();

  const input = (value, max, change, multiline = false) => {
    const node = el(multiline ? 'textarea' : 'input', 'gw-input');
    node.value = value || ''; node.maxLength = max;
    if (multiline) node.rows = 2;
    node.addEventListener('input', () => change(node.value));
    return node;
  };
  const approach = (value, change) => {
    const node = el('select', 'gw-select cw-approach');
    for (const [v, label] of [['dynamic', 'Taught by AI'], ['fixed', 'Written']]) node.add(new Option(label, v, false, value === v));
    node.addEventListener('change', () => change(node.value));
    return node;
  };
  const button = (label, work, disabled = false, style = 'g-secondary') => {
    const b = el('button', style, label);
    b.type = 'button'; b.disabled = disabled; b.onclick = work;
    return b;
  };
  const changeUnit = index => {
    selected = index;
    draw();
    const picker = root.querySelector('.cw-unit-picker');
    (picker.getClientRects().length ? picker : root.querySelector('.cw-unit-link[aria-current]'))?.focus();
  };
  function outlineRow(item, fallback, onTitle) {
    const details = el('details', 'cw-item');
    const summary = el('summary');
    const name = el('span', null, item.title || fallback);
    summary.append(name, gicon('collapse'));
    const body = el('div', 'cw-outline-lesson');
    const title = input(item.title, 120, value => { item.title = value; name.textContent = value || fallback; onTitle?.(); });
    body.append(field('Title', title));
    details.append(summary, body);
    details.open = openRows.has(item);
    rows.set(item, details);
    return body;
  }
  function refreshRow(item, focusTitle = false) {
    draw(focusTitle ? item : null);
    rows.get(item)?.querySelector(focusTitle ? 'input' : 'summary')?.focus();
  }

  function draw(openItem = null) {
    for (const [item, details] of rows) {
      if (details.open) openRows.add(item);
      else openRows.delete(item);
    }
    if (openItem) openRows.add(openItem);
    rows = new Map();

    const header = el('header', 'cw-outline-head');
    const heading = el('h3', null, 'Review the outline');
    heading.tabIndex = -1;
    header.append(heading, el('p', 'g-hint', expanded
      ? 'Check the lesson sequence and place each reading before the lesson it prepares.'
      : dynamic ? 'Check the lesson aims and choose which parts AI teaches.' : 'Check the unit sequence and lesson aims before writing.'));

    const layout = el('div', 'cw-workspace');
    const rail = el('nav', 'cw-unit-nav');
    rail.setAttribute('aria-label', 'Course outline');
    const menu = el('div', 'cw-unit-links');
    const picker = el('select', 'gw-select cw-unit-picker');
    picker.setAttribute('aria-label', 'Outline section');
    picker.onchange = () => changeUnit(Number(picker.value));
    const choices = ['Course details', ...draft.units.map((unit, i) => unit.title || `Unit ${i + 1}`)];
    for (const [index, label] of choices.entries()) {
      const position = index - 1;
      const entry = button(label, () => changeUnit(position), false, 'cw-unit-link');
      if (position >= 0) entry.prepend(el('span', 'cw-unit-index', String(index)));
      if (position === selected) entry.setAttribute('aria-current', 'true');
      menu.append(entry);
      picker.add(new Option(position < 0 ? label : `${index}. ${label}`, position, false, position === selected));
    }
    rail.append(menu, picker, button('Add unit', () => {
      draft.units.push({ title: '', summary: '', lessons: [{ title: '', aim: '' }], practice: '', sources: [],
        ...(expanded ? { readings: [], glossary: true } : {}) });
      selected = draft.units.length - 1;
      draw();
      root.querySelector('.cw-outline-unit input')?.focus();
    }, draft.units.length >= (expanded ? COURSE_LIMITS.units : 9)));

    const panel = el('section', 'cw-panel cw-work-panel');
    const unit = draft.units[selected];
    if (unit) drawUnit(panel, unit, menu, picker);
    else panel.append(el('h4', null, 'Course details'),
      field('Course title', input(draft.title, 120, value => { draft.title = value; })),
      field('Summary', input(draft.summary, 600, value => { draft.summary = value; }, true)));
    layout.append(rail, panel);

    const actions = el('div', 'cw-actions cw-outline-actions');
    actions.append(button('Save outline', () => save(draft)),
      button('Approve outline and write course', () => generate(draft), false, 'g-primary'));
    root.replaceChildren(header, layout, actions);
  }

  function drawUnit(panel, unit, menu, picker) {
    panel.classList.add('cw-outline-unit');
    const u = selected;
    const head = el('header', 'cw-unit-head'), actions = el('div', 'cw-actions');
    const move = offset => {
      [draft.units[u + offset], draft.units[u]] = [unit, draft.units[u + offset]];
      changeUnit(u + offset);
    };
    actions.append(button('Move up', () => move(-1), u === 0),
      button('Move down', () => move(1), u === draft.units.length - 1),
      button('Remove unit', () => {
        draft.units.splice(u, 1);
        changeUnit(Math.min(u, draft.units.length - 1));
      }, draft.units.length <= 2, 'g-link'));
    head.append(el('h4', null, `Unit ${u + 1}`), actions);
    panel.append(head, field('Unit title', input(unit.title, 120, value => {
      unit.title = value;
      const label = value || `Unit ${u + 1}`;
      menu.children[u + 1].lastChild.textContent = label;
      picker.options[u + 1].text = `${u + 1}. ${label}`;
    })), field('Unit focus', input(unit.summary, 400, value => { unit.summary = value; }, true)));

    const placements = [];
    const placementLabel = (lesson, i) => `Before lesson ${i + 1}${lesson.title ? ` · ${lesson.title}` : ''}`;
    if (expanded) {
      const readings = unit.readings ||= [];
      const check = el('input'); check.type = 'checkbox'; check.checked = unit.glossary;
      check.onchange = () => { unit.glossary = check.checked; };
      const glossary = field('Unit glossary', check);
      glossary.classList.add('cw-option');
      panel.append(glossary);
      const section = el('section', 'cw-group');
      const add = button('Add reading page', () => {
        const page = { title: '', aim: '', before: 0 };
        readings.push(page);
        refreshRow(page, true);
      }, readings.length >= COURSE_LIMITS.readingsPerUnit);
      const groupHead = el('header', 'cw-unit-head');
      groupHead.append(el('h5', null, 'Reading pages'), add);
      section.append(groupHead);
      readings.forEach((page, i) => {
        const body = outlineRow(page, `Reading page ${i + 1}`);
        const place = el('select', 'gw-select');
        unit.lessons.forEach((lesson, j) => place.add(new Option(placementLabel(lesson, j), j, false, page.before === j)));
        placements.push(place);
        place.onchange = () => { page.before = Number(place.value); };
        const actions = el('div', 'cw-actions');
        actions.append(button('Move reading up', () => {
          [readings[i - 1], readings[i]] = [page, readings[i - 1]];
          refreshRow(page);
        }, i === 0), button('Remove reading', () => {
          readings.splice(i, 1); draw(); root.querySelector('.cw-group button')?.focus();
        }, false, 'g-link'));
        body.append(field('What should it explain?', input(page.aim, 300, value => { page.aim = value; }, true)),
          field('Place in unit', place), actions);
        section.append(rows.get(page));
      });
      panel.append(section);
    }

    const section = el('section', 'cw-group cw-lessons');
    const groupHead = el('header', 'cw-unit-head');
    groupHead.append(el('h5', null, 'Lessons'), button('Add lesson', () => {
      const lesson = { title: '', aim: '', ...(dynamic ? { approach: 'dynamic' } : {}) };
      unit.lessons.push(lesson);
      refreshRow(lesson, true);
    }, unit.lessons.length >= (expanded ? COURSE_LIMITS.lessonsPerUnit : 3)));
    section.append(groupHead);
    unit.lessons.forEach((lesson, j) => {
      const body = outlineRow(lesson, `Lesson ${j + 1}`, () => {
        for (const place of placements) place.options[j].text = placementLabel(lesson, j);
      }), actions = el('div', 'cw-actions');
      body.append(field('Learning aim', input(lesson.aim, 300, value => { lesson.aim = value; }, true)));
      if (dynamic) body.append(field('How it is taught', approach(lesson.approach || 'dynamic', value => { lesson.approach = value; })));
      actions.append(button('Move lesson up', () => {
        [unit.lessons[j - 1], unit.lessons[j]] = [lesson, unit.lessons[j - 1]];
        for (const page of unit.readings || []) {
          if (page.before === j) page.before = j - 1;
          else if (page.before === j - 1) page.before = j;
        }
        refreshRow(lesson);
      }, j === 0), button('Remove lesson', () => {
        unit.lessons.splice(j, 1);
        for (const page of unit.readings || []) page.before = Math.min(unit.lessons.length - 1, page.before > j ? page.before - 1 : page.before);
        draw(); root.querySelector('.cw-lessons button')?.focus();
      }, unit.lessons.length <= 1, 'g-link'));
      body.append(actions); section.append(rows.get(lesson));
    });
    panel.append(section, field('Practice set', input(unit.practice, 120, value => { unit.practice = value; })));
    if (dynamic) panel.append(field('How it is practised', approach(unit.practiceApproach || 'dynamic', value => { unit.practiceApproach = value; })));
    if (record.sources.length) {
      const sources = el('fieldset', 'cw-outline-sources'); sources.append(el('legend', null, 'Sources for this unit'));
      for (const s of record.sources) {
        const check = el('input'); check.type = 'checkbox'; check.checked = unit.sources.includes(s.name);
        check.onchange = () => { unit.sources = check.checked ? [...unit.sources, s.name] : unit.sources.filter(n => n !== s.name); };
        const label = field(s.name, check); label.classList.add('cw-option');
        sources.append(label);
      }
      sources.append(el('p', 'g-hint', 'With none selected, this unit can draw on all course material.'));
      panel.append(sources);
    }
  }
  draw(); return root;
}
