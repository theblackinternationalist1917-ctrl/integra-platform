/*
 * The dot on the Schedule button: a reminder that has gone off and not been cleared, or a
 * scheduled task whose last run failed. Same dot as Goals' (centreViews.setAttention).
 */

import { setAttention } from './centreViews.js';

const FAILED = /error|unavailable|timed/;

export function scheduleAttention({ api, button = document.getElementById('view-schedule') }) {
  async function refresh() {
    try {
      const [reminders, tasks] = await Promise.all([api.reminders.list(), api.tasks.list()]);
      const fired = reminders.filter((r) => r.fired).length;
      const failed = tasks.filter((t) => FAILED.test(t.lastStatus || '')).length;
      setAttention(button, fired + failed > 0, fired + failed ? 'Schedule, needs a look' : 'Schedule');
    } catch { /* the page itself reports problems */ }
  }
  api.reminders.onChanged(refresh);
  api.tasks.onChanged(refresh);
  setInterval(refresh, 60000);
  refresh();
  return { refresh };
}
