/** Wait for every save, then propagate failures instead of acknowledging them as saved. */
export async function flushAll(tasks) {
  const results = await Promise.allSettled(tasks.map(task => Promise.resolve().then(task)));
  const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
  if (errors.length) throw new Error(errors.map(error => error?.message || String(error)).join('\n'));
}
