# W6.5 — the cited span's offset, and the test's leaked directory

**Tick:** W6.5, 2026-10-17 10:18Z–. Lane lease `lane-1792232326-61330`, claimed 10:18:46Z.
**Item:** the W6.2 gate's two non-blocking findings (`ops/reviews/review-20261017T083653Z.md`,
verdict MINOR), taken in the reviewer's own words.

## The question

Finding 1: does `mentionOf` / `_mention` return an offset that actually points at the link inside the
span it returns?
Finding 2: does `test/vaultLinks.test.js` leave its task-store directory behind on every run?

## Finding 1 — the offset

`mentionOf`'s long-line branch handed back `line.slice(start, stop).trim()` but returned `at - start`.
When the span's own leading characters are whitespace, `trim()` removes them and the returned offset
is then past the link the span still holds. The reviewer's case:
`{"text":"[[Leaf]] tail","at":80,"actual":0}`.

The same expression, same branch, in the reference host the app mirrors:
`hostnav.py`'s `_mention`, line 153 — `return line[start:stop].strip(), at - start`.

Both fixed by subtracting the whitespace the strip removed:

| host | site | before | after |
| --- | --- | --- | --- |
| app | `src/main/vaultLinks.js` `mentionOf` | `[line.slice(start, stop).trim(), at - start]` | `[span.trim(), at - start - (span.length - span.trimStart().length)]` |
| engine | `src/integra_runtime/hostnav.py` `_mention` | `line[start:stop].strip(), at - start` | `span.strip(), at - start - (len(span) - len(span.lstrip()))` |

The class is exactly two sites: the **short**-line branch of each is already correct
(`at - (len - len(lstrip))`), and `src/renderer/js/tables.js:37` already uses the subtraction shape.
No other site in either repo computes a trimmed offset.

### Boundary case added to each suite

Both suites previously asserted only the case the function was *written* for — a link at column 250 of
a `'x'`-filled line, whose span carries no leading whitespace — so both passed with the defect in.

| suite | assertion | fixed | HEAD (mutation) |
| --- | --- | --- | --- |
| app `test/vaultLinks.test.js` | `' '.repeat(250) + '[[Leaf]] tail'` via `mentionOf` and via `linksIn` | `at = 0` | `at = 80` |
| engine `tests/test_runtime_links.py` | `' ' * 250 + '[[Leaf]] tail'` via `hostnav.links_in` | `at = 0` | `at = 80` |

The gate reproduced the pair independently: *"current `at=0`; HEAD `at=80`"*, plus 15
whitespace/window boundary cases passing on both current implementations.

## Finding 2 — the leaked directory

`test/vaultLinks.test.js:178` created its task store with
`new TaskStore(sync.mkdtempSync(path.join(os.tmpdir(), 'integra-links-tasks-')))` and registered no
cleanup, so every run left one behind. Fixed beside the fixture's own teardown:

```js
const taskStoreDir = sync.mkdtempSync(path.join(os.tmpdir(), 'integra-links-tasks-'));
t.after(() => fs.rm(taskStoreDir, { recursive: true, force: true }));
```

| reading | new `integra-links-tasks-*` dirs |
| --- | --- |
| fixed, one run of `test/vaultLinks.test.js` | **0** |
| the same run with the `t.after` line removed | **1** |
| already accumulated under `os.tmpdir()` before this tick | **22** |

The gate confirmed it independently by instrumenting `fs.mkdtempSync`:
`TASK STORE CLEANUP [{"exists":false}]`.

## Falsification

Six readings, from `/tmp/wf65_falsify2.py` and `/tmp/wf65_tmpdir.py`, all on the *fixed* bytes as the
backup: each mutation takes its own test red (`rc=1`), the restore is byte-identical, and the restored
file runs green.

| site | fixed | mutated | restored md5 |
| --- | --- | --- | --- |
| `vaultLinks.js` | rc=0 | rc=1 | `d15baa8e028c307ba062156c53113370` == backup |
| `hostnav.py` | rc=0 | rc=1 | `b2995e96b1163c6b1ae3036587d68b8b` == backup |
| `vaultLinks.test.js` reap | 0 new dirs | 1 new dir | restored identical |

## A self-inflicted defect in this tick's own first sweep (rule 17)

The first version (`/tmp/wf65_falsify.py`) took its `/tmp` copies **before** the fix, so "restore from
a copy" put the *defective* file back — the sweep then read `restored rc=1` for both hosts and its
own verdict was `SWEEP FAIL`. That reading is not the fix failing; it is the pre-fix bytes, restored
by mistake. Both values: **first sweep `restored rc=1` (green-on-mutation) → corrected sweep, which
backs up the fixed bytes, `restored rc=0` and `md5` == backup.** The lesson is the skill's own rule
read the other way round: the copy you restore from must be the artefact you intend to end with, and
"back up before mutating" means *after* the fix, not before it. No commit carried the bad state; the
two source files were re-fixed and the corrected sweep is the reading above.

Second, a bytecode trap the same sweep had to avoid: the engine's pytest runs set a **unique
`PYTHONPYCACHEPREFIX` per run**, because a mutate-then-restore inside one second can otherwise leave a
stale `.pyc` executing the mutation while the source reads restored (the W6.1 entry in the state
file's corrections log).

## What this does not show

- **No built artefact's behaviour moved.** `hostnav.py` is a reference/synthetic host — nothing under
  `src/` imports it (`grep -rn hostnav src/ --include=*.py -l` → `engine.py`'s comment only) — and the
  engine's `note_links` tool **discards `at`**, so neither the packaged engine nor the installed app
  reads this offset on any path the app currently takes. Nothing was rebuilt, packaged or installed,
  and no `at` field reaches a user.
- **No model chose anything** — this tick made no provider call (spend=$0; the review gate rides the
  operator's ChatGPT window).
- **The installed app is behind the source for `vaultLinks.js`** (the W6.3 install, md5
  `d27edb1c…`). It is not repackaged here, and by the point above it does not need to be for this
  change; recorded so the boundary is stated rather than implied.
- The 22 accumulated `integra-links-tasks-*` directories were **not** deleted — a lane's `rm` is not
  the operator's call and the finding's minimal fix is the cleanup registration.

## Re-run lines

```sh
cd ~/Documents/Experimental\ Harness && .venv/bin/python /tmp/wf65_falsify2.py    # both offsets
cd ~/Documents/Experimental\ Harness && .venv/bin/python /tmp/wf65_tmpdir.py      # the reap's own oracle
cd ~/Documents/Experimental\ Harness && .venv/bin/python -m pytest -q             # rc=0, 57 files / 1123 collected
cd ~/Documents/Integra\ GUI && npm run check && npm test                          # rc=0, 926 passed / 0 failed
```
