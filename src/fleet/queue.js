import { DatabaseSync } from 'node:sqlite';

export function openQueue(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    CREATE TABLE IF NOT EXISTS fleet_jobs (
      id TEXT PRIMARY KEY NOT NULL,
      worker TEXT NOT NULL,
      model TEXT NOT NULL,
      prompt TEXT NOT NULL,
      text TEXT
    )
  `);
  const insert = db.prepare(`
    INSERT INTO fleet_jobs (id, worker, model, prompt)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (id) DO NOTHING
  `);
  const select = db.prepare('SELECT id, worker, model, prompt, text FROM fleet_jobs WHERE id = ?');
  const finish = db.prepare('UPDATE fleet_jobs SET text = ? WHERE id = ? AND worker = ? AND text IS NULL');

  function get(id) {
    const row = select.get(id);
    if (!row) return null;
    return { ...row, status: row.text === null ? 'queued' : 'completed' };
  }

  return {
    submit({ id, worker, model, prompt }) {
      if ([id, worker, model, prompt].some(value => typeof value !== 'string' || !value.length)) {
        throw new Error('Job ID, worker, model and prompt must be non-empty strings');
      }
      insert.run(id, worker, model, prompt);
      const job = get(id);
      if (job.worker !== worker || job.model !== model || job.prompt !== prompt) {
        throw new Error('Job ID already used: ' + id);
      }
      return job;
    },
    get,
    complete(id, worker, text) {
      if (typeof id !== 'string' || typeof worker !== 'string') {
        throw new Error('Job ID and worker must be strings');
      }
      if (typeof text !== 'string') throw new Error('Job result must be a string');
      finish.run(text, id, worker);
      const job = get(id);
      if (!job) throw new Error('Unknown job: ' + id);
      if (job.worker !== worker) throw new Error('Job is assigned to a different worker');
      return job;
    },
    close() { db.close(); }
  };
}
