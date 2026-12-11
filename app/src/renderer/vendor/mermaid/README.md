# Mermaid 12.0.0 (vendored)

The minified ES-module build of [Mermaid](https://mermaid.js.org) (MIT, licence beside this
file), copied from the npm package's `dist/` without source maps: `mermaid.esm.min.mjs` and
its 104 chunks. Self-contained — no bare imports, no `eval` — so it needs neither the import
map nor the package's ~120 MB of dependencies. Loaded only when a note has a ```mermaid
block (`src/renderer/js/mermaid.js`).

Mermaid builds its SVG with `innerHTML` internally and sanitises it itself
(`securityLevel: 'strict'`); our wrapper takes the result through `DOMParser`, so the
project's no-`innerHTML` rule holds for our own code. To update: `npm pack mermaid`, copy
`dist/mermaid.esm.min.mjs` and `dist/chunks/mermaid.esm.min/*.mjs`, and bump the version here.
