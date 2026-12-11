/* Visible evidence for problem figures; these helpers never expose an answer key. */
export function hiddenReadouts(q) {
  if (q.type === 'read') return [q.ask];
  if (q.type === 'choice' || q.type === 'numeric') return (q.figure?.derived || []).map(d => d.name);
  return [];
}
export function assessmentOf(q) {
  return { type: q.type, prompt: q.prompt, at: q.at || {},
    ...(q.type === 'read' ? { ask: q.ask } : {}), hiddenReadouts: hiddenReadouts(q) };
}
