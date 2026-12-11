# Probe — decks: ribbon changes reach the page while a box is being written (2026-10-17)

**Lane:** presentations (decks) formatting bug reported by the user — "clicking centre does
not actually center the writing".

## Red
Drive: `/tmp/opencode/deck-align-probe6.js` (real CDP input events, electron dev run).
1. Double-click a body box → `is-writing: true` (the caret is in the box).
2. Ribbon Alignment → Centre while editing: model takes `align: 'center'`
   (strip thumb, drawn from the model, shows centre) but the page keeps `textAlign: left` —
   `deckCanvas.draw()` refuses to redraw under the text being written (`if (editing) return;`),
   and nothing else repaints the live box. Bold/italic work while editing because they go through
   `writeCommand` (document.execCommand on the live body); the alignment/valign/bullets/style/size
   menus only mutate the model.
3. Clicking away reads `textAlign: left` as well, until a redraw finally shows the model.

## Green
Unit: `test/deckStyle.test.mjs` (`npm test`) — the canvas's `refreshEditing` repaints the box
being written with the same painter drawing builds elements from (`paintTextStyle`,
`deckRender.js`), structure untouched; does nothing when nothing is being written.
`deckBar.each` calls it after `ctx.change` for text elements.

Drive again in the app: `/tmp/opencode/deck-align-probe7.js`, commit `0bdb7d6`:
1. editing: `true`
2. while editing, Centre → `textAlign = center`, still `is-writing: true`
3. after leaving: `textAlign = center`, not writing
4. on disk: `align: "center"`

## Gates
`npm run check` rc=0; `npm test` 955/955; `npm run smoke` rc=0.
Note: an outside demo-packaging job (build/ logs 14:16–17:48) left a full repo copy under
`build/demo-gui-frozen-0201bf3/` that `node --test` discovered (~949 duplicate tests), and the
volume reached 0 bytes free, failing the local-models disk gate everywhere. With the user's
approval the frozen copy and superseded dist copies were deleted (3 GB freed); the gate runs green.
