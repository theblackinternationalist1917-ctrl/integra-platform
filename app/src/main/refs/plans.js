'use strict';
/* Plans and their cards (goals/store.js). Plans live in the app's own folder, so one the person does not have is 'elsewhere'. */
const { walk } = require('../goals/store');

const find = (plans, id) => plans.find((p) => p.id === id);
const card = (plan, id) => { for (const { node } of walk(plan.children)) if (node.id === id) return node; return null; };
const when = (node) => (node.due ? `Due ${node.due.replace('T', ' ')}` : '');

function plansResolver(store) {
  return {
    async resolve(ref) {
      const plan = find(await store.list(), ref.id);
      if (!plan) return { access: 'elsewhere', glyph: 'plan' };
      if (!ref.sub.card) return { access: 'ok', glyph: 'plan', title: plan.title, where: 'Plans', excerpt: plan.summary.split('\n')[0].slice(0, 160) };
      const node = card(plan, ref.sub.card);
      if (!node) return { access: 'missing', glyph: 'card' };
      return { access: 'ok', glyph: 'card', title: node.title, where: plan.title,
        excerpt: [node.status === 'done' ? 'Done' : node.status === 'failed' ? 'Failed' : 'Open', when(node)].filter(Boolean).join(' · '),
        card: { status: node.status, due: node.due } };
    },
    open: (ref) => ({ view: 'goals', args: { plan: ref.id, card: ref.sub.card || null } }),
    async search(query) {
      const q = query.toLowerCase(), rows = [];
      for (const plan of await store.list()) {
        if (!q || plan.title.toLowerCase().includes(q)) rows.push({ ref: `integra://open/plan/${plan.id}`, title: plan.title, where: 'Plans' });
        for (const { node } of walk(plan.children)) {
          if (q && node.title.toLowerCase().includes(q)) rows.push({ ref: `integra://open/plan/${plan.id}/card/${node.id}`, title: node.title, where: plan.title });
        }
      }
      return rows.slice(0, 50);
    },
  };
}
module.exports = { plansResolver };
