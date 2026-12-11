'use strict';
/*
 * Reminders for goals with a due date: a system notification at each of the plan's lead times
 * (a day before, an hour before, and at the time, unless the plan says otherwise) and once more
 * when a goal is overdue. A goal with a date and no time is reminded in the morning instead
 * (fireAt): at 9:00 on the day and 9:00 the day before. The dock shows how many are overdue.
 *
 * Checked every minute in the main process, whatever vault is open — or with no window at all,
 * since on the Mac the app keeps running when its windows close. Each reminder is sent once:
 * what went out is recorded, and several leads that come due together (the app was closed, or a
 * due date was set close) collapse into the most urgent. Opening the app after a while away
 * gives one summary rather than a burst.
 *
 * A problem set that reaches its due date without a passing attempt is marked failed here, with
 * the missed attempt recorded like any other.
 */
const { deadline, walk, newId } = require('./store');

const MINUTE = 60000;
/** A goal with a date but no time is due by the end of that day; its reminders come in the morning. */
const MORNING = 9;

/** When a reminder `lead` minutes ahead of `due` is sent, or null for none. A dated goal (no time)
    is reminded at 9:00 on the day and at 9:00 a whole number of days before; leads under a day
    would land in the night before the end of the day, so they are not sent for it. */
function fireAt(due, at, lead) {
  if (String(due).includes('T')) return at - lead * MINUTE;
  if (lead > 0 && lead < 1440) return null;
  const day = new Date(at);
  day.setHours(MORNING, 0, 0, 0);
  day.setDate(day.getDate() - Math.round(lead / 1440));
  return day.getTime();
}

/** "due today", "due tomorrow", "due in 3 days" — for a dated goal, by the calendar. */
function dueDay(at, now) {
  const start = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const days = Math.round((start(at) - start(now)) / (1440 * MINUTE));
  return days <= 0 ? 'due today' : days === 1 ? 'due tomorrow' : `due in ${days} days`;
}

/** "in 1 hour", "tomorrow at 17:00", "today" — how far off a deadline is, in words. */
function when(at, now) {
  const left = at - now;
  if (left <= 0) return 'now';
  if (left < 90 * MINUTE) { const m = Math.max(1, Math.round(left / MINUTE)); return m >= 55 ? 'in 1 hour' : `in ${m} min`; }
  if (left < 20 * 60 * MINUTE) return `in ${Math.round(left / (60 * MINUTE))} hours`;
  const days = Math.round(left / (1440 * MINUTE));
  return days <= 1 ? 'tomorrow' : `in ${days} days`;
}

class Reminders {
  constructor({ store, notify, badge = () => {}, changed = () => {}, now = Date.now, interval = MINUTE }) {
    Object.assign(this, { store, notify, badge, changed, now, interval });
    this.timer = null;
    this.checking = null;
  }

  start() {
    this.check({ launch: true }).catch(() => {});
    this.timer = setInterval(() => this.check().catch(() => {}), this.interval);
    this.timer.unref?.();
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  check(options) {
    // One pass at a time: a slow disk must not let two passes send the same reminder.
    this.checking ||= this.pass(options).finally(() => { this.checking = null; });
    return this.checking;
  }

  async pass({ launch = false } = {}) {
    const now = this.now();
    const sent = this.store.state.sent;
    const out = [];
    const record = [];
    const failedPlans = new Set();
    let overdue = 0;
    for (const plan of await this.store.list()) {
      for (const { node } of walk(plan.children)) {
        const at = deadline(node.due);
        if (at == null || node.status !== 'open') continue;
        const key = (lead) => `${plan.id}:${node.id}:${node.due}:${lead}`;
        if (now > at) {
          if (node.kind === 'problems') { failedPlans.add(plan.id); continue; }
          overdue += 1;
          if (!sent[key('late')]) {
            // A minute-by-minute check lands just after the time more often than on it.
            out.push({ plan, node, body: `${plan.title} · ${now - at < 10 * MINUTE && String(node.due).includes('T') ? 'due now' : 'overdue'}`, at });
            record.push(key('late'), ...plan.remind.map(key));
          }
          continue;
        }
        const due = plan.remind.filter((lead) => { const t = fireAt(node.due, at, lead); return t != null && now >= t && !sent[key(lead)]; });
        if (!due.length) continue;
        const said = String(node.due).includes('T') ? `due ${when(at, now)}` : dueDay(at, now);
        out.push({ plan, node, body: `${plan.title} · ${said}`, at });
        record.push(...due.map(key));
      }
    }
    // Problem sets past their date, unpassed: failed, with the miss on record.
    for (const id of failedPlans) {
      const missed = await this.store.update(id, (plan) => {
        const hit = [];
        for (const { node } of walk(plan.children)) {
          const at = deadline(node.due);
          if (node.kind !== 'problems' || node.status !== 'open' || at == null || now <= at) continue;
          node.status = 'failed';
          node.attempts.push({ id: newId(), at, missed: true, score: 0, total: node.set?.problems.length || 0, pass: false, disputes: [] });
          hit.push(node);
        }
        return hit.map((node) => ({ plan, node, body: `${plan.title} · not done by its date, so marked failed`, at: now }));
      });
      out.push(...missed);
    }
    this.badge(overdue);
    if (failedPlans.size) this.changed();
    if (!out.length) return [];
    await this.store.markSent(record);
    if (launch && out.length > 2) {
      const late = out.filter((o) => o.at <= now).length;
      const soon = out.length - late;
      const parts = [soon && `${soon} coming up`, late && `${late} overdue or missed`].filter(Boolean);
      this.notify({ title: 'While you were away', body: parts.join(', '), planId: null, nodeId: null });
    } else {
      for (const o of out) this.notify({ title: o.node.title, body: o.body, planId: o.plan.id, nodeId: o.node.id });
    }
    return out;
  }
}

module.exports = { Reminders, when, fireAt, dueDay };
