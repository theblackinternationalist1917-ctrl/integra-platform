#!/usr/bin/env node
'use strict';
/*
 * A course written by a model this bench does not call itself: Integra GUI's own writer
 * (courseWriter.js — outline, units, checks, corrections, quotes, review) run against relay_engine.py,
 * which answers from saved replies and saves the prompt of any it lacks. Run, answer what is pending,
 * run again; each run gets further, and the last one saves the course.
 *
 *   node bench/relay/course_relay.js <dir> --request "…" [--material a.md,b.md] [--units 3] [--level intro]
 *
 * <dir>/pending/*.json are prompts to answer (into <dir>/replies/<key>.txt); <dir>/course.json is the result.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const GUI = '/Users/anonymous/Documents/Integra GUI';
const HARNESS = path.resolve(__dirname, '..', '..');
const { courseWriter } = require(path.join(GUI, 'src/main/goals/courseWriter.js'));
const { CourseStore } = require(path.join(GUI, 'src/main/goals/courses.js'));
const arg = (name, fallback = null) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };

(async () => {
  const dir = path.resolve(process.argv[2]);
  fs.mkdirSync(path.join(dir, 'replies'), { recursive: true });
  fs.rmSync(path.join(dir, 'pending'), { recursive: true, force: true });
  const engine = {
    settings: async () => ({ settings: { provider: 'relay', model: arg('--model', 'claude-haiku-5-5 (relayed)') } }),
    request: async (op, msg) => {
      const run = spawnSync(path.join(HARNESS, '.venv/bin/python'), [path.join(__dirname, 'relay_engine.py'), dir], { input: JSON.stringify({ op, msg }), encoding: 'utf8', maxBuffer: 64 << 20 });
      const out = JSON.parse(run.stdout || '{}');
      if (out.ok) return out.result;
      throw new Error(out.pending ? `pending ${out.pending}` : out.error || run.stderr);
    },
  };
  const material = (arg('--material') || '').split(',').filter(Boolean).map((f) => ({ name: path.basename(f).replace(/\.[^.]+$/, ''), text: fs.readFileSync(f, 'utf8') }));
  const store = new CourseStore(fs.mkdtempSync(path.join(os.tmpdir(), 'relay-courses-')));
  const said = [];
  try {
    const summary = await courseWriter({ engine, store, material: async () => material }).write(
      { request: arg('--request'), sources: [], units: Number(arg('--units', 3)), level: arg('--level', 'intro') }, (t) => said.push(t));
    const course = await store.full(summary.id);
    fs.writeFileSync(path.join(dir, 'course.json'), JSON.stringify(course, null, 1));
    console.log(`written: ${course.title} — ${summary.units} units, ${summary.items} items`);
    for (const n of course.notes) console.log(`note: ${n}`);
  } catch (e) {
    console.log(`stopped: ${e.message.slice(0, 400)}`);
  }
  const pending = fs.existsSync(path.join(dir, 'pending')) ? fs.readdirSync(path.join(dir, 'pending')) : [];
  console.log(`pending: ${pending.length}${pending.length ? ` — ${pending.join(' ')}` : ''}`);
  for (const t of said) console.log(`  · ${t}`);
})();
