'use strict';
/*
 * Hybrid logical clocks for the journal. A stamp is a fixed-width string, so plain string
 * comparison orders stamps: `<wall ms, 13 digits>-<counter, 4 hex>-<device id>`. The device id
 * breaks ties, so every device that reads the same records merges them in the same order.
 */
const WALL = 13;

function format(wall, counter, device) {
  return `${String(wall).padStart(WALL, '0')}-${counter.toString(16).padStart(4, '0')}-${device}`;
}

function parse(stamp) {
  const match = /^(\d{13})-([0-9a-f]{4})-(.+)$/.exec(String(stamp));
  return match ? { wall: Number(match[1]), counter: parseInt(match[2], 16), device: match[3] } : null;
}

/** A clock for `device`. `tick()` is the next stamp; `observe()` folds in a stamp read from disk. */
function clock(device, now = Date.now) {
  let wall = 0;
  let counter = 0;
  return {
    tick() {
      const t = now();
      if (t > wall) { wall = t; counter = 0; } else counter += 1;
      if (counter > 0xffff) { wall += 1; counter = 0; }
      return format(wall, counter, device);
    },
    observe(stamp) {
      const p = parse(stamp);
      if (!p) return;
      if (p.wall > wall || (p.wall === wall && p.counter > counter)) { wall = p.wall; counter = p.counter; }
    },
  };
}

module.exports = { clock, format, parse };
