/*
 * What the vault already calls things.
 *
 * The properties card is built synchronously inside a CodeMirror widget, so it cannot await
 * anything — but the suggestions it offers come from a scan in the main process. This holds
 * the last answer, refreshed when a note opens or the vault changes, and read synchronously
 * by whoever is drawing.
 *
 * A snapshot that is a few seconds stale is the right failure here: the cost is one missing
 * suggestion for a property invented moments ago, and the alternative is a card that cannot
 * be drawn until a scan finishes.
 */

let snapshot = { keys: [], values: {} };

/** Replace the snapshot. Called after a refresh; never throws on a malformed answer. */
export function set(next) {
  snapshot = {
    keys: Array.isArray(next?.keys) ? next.keys : [],
    values: next?.values && typeof next.values === 'object' ? next.values : {},
  };
}

/** Property names in use, most-used first. */
export function keys() {
  return snapshot.keys;
}

/**
 * Values seen for a property, most-used first.
 *
 * `already` is what the row holds now, which is filtered out: offering a tag that is
 * currently one chip to the left is a suggestion that cannot be taken.
 */
export function valuesFor(key, already = []) {
  const seen = new Set(already.map((v) => String(v).toLowerCase()));
  return (snapshot.values[key] ?? []).filter((v) => !seen.has(String(v).toLowerCase()));
}

/** Pull a fresh snapshot. Failure leaves the previous one in place rather than emptying it. */
export async function refresh(api) {
  try {
    set(await api.vault.properties());
  } catch {
    // Suggestions are a convenience; losing them must not be visible as an error.
  }
}
