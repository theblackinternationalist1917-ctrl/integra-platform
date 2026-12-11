'use strict';
// Capacity-weighted scheduling across the entire eligible set. No fixed relay count.
// Virtual finish time accounts for BYTES (including fan-out), not frames or host time.
class Allocator {
  constructor() { this.finish = new Map(); this.clock = 0; }
  choose(candidates, bytes, fanout) {
    let best = null;
    for (const c of candidates) {
      if (!Number.isFinite(c.capacity) || c.capacity <= 0) continue;
      const cost = bytes * Math.max(1, fanout(c.id));
      const finish = Math.max(this.clock, this.finish.get(c.id) || 0) + cost / c.capacity;
      if (!best || finish < best.finish || (finish === best.finish && c.id < best.id)) best = { id: c.id, finish };
    }
    if (!best) return null;
    this.finish.set(best.id, best.finish);
    const live = new Set(candidates.map(c => c.id));
    for (const id of this.finish.keys()) if (!live.has(id)) this.finish.delete(id);
    this.clock = Math.min(...candidates.filter(c => c.capacity > 0).map(c => this.finish.get(c.id) || this.clock));
    return best.id;
  }
}

class Budget {
  constructor(rate = 125000, now = Date.now()) { this.rate = rate; this.tokens = rate / 2; this.time = now; }
  set(rate) { this.rate = Math.max(0, rate); this.tokens = Math.min(this.tokens, this.rate / 2); }
  take(bytes, now = Date.now()) {
    this.tokens = Math.min(this.rate / 2, this.tokens + Math.max(0, now - this.time) * this.rate / 1000);
    this.time = now;
    if (bytes > this.tokens) return false;
    this.tokens -= bytes;
    return true;
  }
}

// A bounded probe estimates achievable upload; sustained backpressure lowers the budget.
// This is an estimate of the observed paths, never a claim about the user's ISP plan.
class Capacity {
  constructor(limit = 1250000) { this.limit = limit; this.estimate = Math.min(125000, limit); this.samples = 0; }
  sample(bytes, elapsedMs) {
    if (elapsedMs < 1 || elapsedMs > 10000 || bytes < 1024) return;
    const observed = Math.min(this.limit, bytes * 1000 / elapsedMs * 0.65);
    this.estimate = Math.max(16000, Math.min(this.limit, this.samples++ ? this.estimate * 0.7 + observed * 0.3 : observed));
  }
  congested() { this.estimate = Math.max(16000, this.estimate * 0.7); }
}
module.exports = { Allocator, Budget, Capacity };
