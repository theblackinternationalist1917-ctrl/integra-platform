/*
 * Renames and moves, told to whoever holds a path.
 *
 * Every rename in the app — the inline title, the explorer, the file tree, an undo — ends in
 * `vault.rename` or `vault.move`. Wrapping those two once means the open note follows its
 * file everywhere, rather than each caller remembering to tell the editor (most did not,
 * and the editor's next save then recreated the old file).
 */

/** The bridge, with `rename` and `move` reporting each `{from, to}` to `onMove` once done. */
export function withMoves(api, onMove) {
  const vault = api.vault;
  return {
    ...api,
    vault: {
      ...vault,
      async rename(from, to) {
        const result = await vault.rename(from, to);
        onMove(from, to);
        return result;
      },
      async move(paths, dir) {
        const pairs = await vault.move(paths, dir);
        for (const { from, to } of pairs) onMove(from, to);
        return pairs;
      },
    },
  };
}
