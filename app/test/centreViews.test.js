import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCentreViews, slotsFor } from '../src/renderer/js/centreViews.js';

const fake = (id, group) => {
  let on = false;
  const button = { style: { props: {}, setProperty(k, v) { this.props[k] = v; } }, addEventListener() {} };
  return { id, group, button, label: id, isOpen: () => on, open: async () => { on = true; }, close: () => { on = false; } };
};

test('three buttons are centred on the window midline, 36 px apart', () => {
  assert.deepEqual(slotsFor(['browser', 'goals', 'curriculum']), { goals: -1, curriculum: 0, browser: 1 });
});

test('the atlas star is slot 0 with two on each side', () => {
  assert.deepEqual(slotsFor(['goals', 'curriculum', 'atlas', 'news', 'browser']),
    { goals: -2, curriculum: -1, atlas: 0, news: 1, browser: 2 });
});

test('opening a view closes one in another group, but not one in its own group', async () => {
  const centre = createCentreViews();
  const goals = fake('goals', 'pane'), course = fake('curriculum', 'pane'), web = fake('browser');
  for (const v of [goals, course, web]) centre.register(v);
  await centre.open('goals');
  await centre.open('curriculum');
  assert.equal(goals.isOpen(), true);
  await centre.open('browser');
  assert.equal(goals.isOpen(), false);
  assert.equal(centre.active(), 'browser');
  centre.toggle('browser');
  assert.equal(centre.active(), null);
});

test('a view that throws while opening is closed and reported', async () => {
  const errors = [];
  const centre = createCentreViews({ onError: (v, e) => errors.push([v.id, e.message]) });
  const bad = fake('atlas'); bad.open = async () => { throw new Error('no tiles'); };
  centre.register(bad);
  await centre.open('atlas');
  assert.deepEqual(errors, [['atlas', 'no tiles']]);
  assert.equal(centre.active(), null);
});

test('buttons get their slot', () => {
  const centre = createCentreViews();
  const a = fake('goals'), b = fake('browser');
  centre.register(a); centre.register(b);
  assert.equal(a.button.style.props['--slot'], '-0.5');
  assert.equal(b.button.style.props['--slot'], '0.5');
});

test('startup reserves the full shell slots before every view has registered', () => {
  const previous = globalThis.document;
  globalThis.document = { getElementById: (id) => ['goals', 'curriculum', 'atlas', 'news', 'browser'].some((name) => id === `toggle-${name}`) ? {} : null };
  try {
    const centre = createCentreViews(), goals = fake('goals'), browser = fake('browser');
    centre.register(goals);
    assert.equal(goals.button.style.props['--slot'], '-2');
    centre.register(browser);
    assert.equal(browser.button.style.props['--slot'], '2');
    assert.equal(goals.button.style.props['--slot'], '-2');
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});

test('setAttention marks and clears a button, and relabels it', async () => {
  const { setAttention } = await import('../src/renderer/js/centreViews.js');
  const attrs = {};
  const button = { dataset: {}, setAttribute: (k, v) => { attrs[k] = v; } };
  setAttention(button, true, 'Goals, 2 due');
  assert.equal(button.dataset.attention, 'true');
  assert.equal(attrs['aria-label'], 'Goals, 2 due');
  setAttention(button, false);
  assert.equal(button.dataset.attention, 'false');
  setAttention(null, true);
});

test('activeViews tracks single and multiple simultaneous views, notifies listeners, and closes all', async () => {
  const centre = createCentreViews();
  const news = fake('news', 'reading'), web = fake('browser', 'reading'), net = fake('networks');
  for (const v of [news, web, net]) centre.register(v);
  const snapshots = [];
  const off = centre.onChange(() => snapshots.push(centre.activeViews()));

  await centre.open('news');
  assert.deepEqual(centre.activeViews(), ['news']);

  await centre.open('browser');
  assert.deepEqual(centre.activeViews(), ['news', 'browser']);

  centre.setViewAttention('goals', true, '2 due');
  assert.equal(centre.hasAttention(), true);
  assert.equal(centre.attentionFor('goals'), '2 due');

  centre.closeAll();
  assert.deepEqual(centre.activeViews(), []);
  assert.equal(snapshots.at(-1).length, 0);
  off();
});
