/*
 * Community: plans other people shared, each reviewed before the hub listed it
 * (main/goals/community.js). A search over them, and each as a card — what it is, who made it,
 * what it holds — with Add, which goes through the same confirmation as any imported plan.
 * Publishing one of your own starts from that plan's menu.
 */

import { el, gicon, motion, plainError } from './goalsKit.js';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function communityView(host, { api, onAdded }) {
  const root = el('div', 'gc');
  host.appendChild(root);
  const head = el('div', 'gc-head');
  const lead = el('p', 'gc-lead', 'Plans other people shared, each reviewed before it was listed. To share one of yours, right-click its card and choose Publish to the community.');
  const search = el('input', 'gc-search');
  search.type = 'search';
  search.placeholder = 'Search by name, subject or author';
  search.setAttribute('aria-label', 'Search community plans');
  const hub = el('button', 'g-link', 'The hub on GitHub');
  hub.type = 'button';
  hub.addEventListener('click', () => api.goals.openHub());
  const row = el('div', 'gc-row');
  row.append(search, hub);
  head.append(lead, row);
  const status = el('p', 'g-hint gc-status');
  const grid = el('div', 'gh-grid gc-grid');
  root.append(head, status, grid);

  let data = null;
  let loading = null;
  search.addEventListener('input', () => draw());

  function render() {
    if (!data && !loading) {
      loading = api.goals.community().then((r) => { data = r; }, (e) => { data = { ok: false, reason: plainError(e) }; })
        .finally(() => { loading = null; draw(true); });
    }
    draw(true);
  }

  function draw(animate = false) {
    grid.replaceChildren();
    if (loading && !data) { status.textContent = 'Fetching the community list…'; row.hidden = true; return; }
    if (!data?.ok) {
      status.textContent = '';
      row.hidden = true;
      const box = el('div', 'gh-invite');
      box.append(el('div', 'gh-art', ''), el('h2', 'gh-invite-title', 'Community plans are not available'), el('p', 'gh-invite-text', data?.reason || ''));
      box.firstChild.appendChild(gicon('people', 'g-icon gh-bulb'));
      grid.appendChild(box);
      return;
    }
    row.hidden = false;
    hub.hidden = !data.hub;
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const shown = data.plans.filter((p) => words.every((w) => `${p.title} ${p.summary} @${p.author}`.toLowerCase().includes(w)))
      .sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
    status.textContent = [
      data.stale ? `Showing the list as it last was — the hub could not be reached (${data.reason}).` : '',
      words.length ? `${plural(shown.length, 'plan')} match.` : `${plural(data.plans.length, 'plan')} shared so far.`,
    ].filter(Boolean).join(' ');
    shown.forEach((p, i) => {
      const c = card(p);
      grid.appendChild(c);
      if (animate) motion(c, [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: Math.min(400, i * 40), fill: 'backwards' });
    });
  }

  function card(p) {
    const c = el('article', 'gh-card gc-card');
    c.dataset.id = p.id;
    const words = el('div', 'gh-words');
    words.append(el('strong', 'gh-title', p.title), el('span', 'gc-author', `by @${p.author}`), el('span', 'gh-sub', p.summary));
    const facts = [plural(p.goals, 'goal'), ...(p.sets ? [plural(p.sets, 'problem set')] : []), ...(p.files ? [plural(p.files, 'file')] : []),
      ...(p.offline ? ['works without AI'] : [])];
    const foot = el('div', 'gh-foot');
    const add = el('button', 'g-primary gc-add', 'Add');
    add.type = 'button';
    add.addEventListener('click', async () => {
      add.disabled = true;
      add.textContent = 'Adding…';
      try {
        const done = await api.goals.communityAdd(p.id);
        add.textContent = done ? 'Added' : 'Add';
        if (done) onAdded(done); else add.disabled = false;
      } catch (e) {
        add.textContent = plainError(e);
        setTimeout(() => { add.textContent = 'Add'; add.disabled = false; }, 5000);
      }
    });
    foot.append(el('span', 'gc-facts', facts.join(' · ')), add);
    c.append(words, foot);
    return c;
  }

  /** Fetched again the next time the page shows, so a newly listed plan appears. */
  const forget = () => { if (!loading) data = null; };
  return { render, forget, el: root };
}
