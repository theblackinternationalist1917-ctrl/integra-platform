# W6.2 — the GUI half of `vault.links`, finished from a dead tick's tree

**Date:** 2026-10-17 · **Tick:** W6.2 · **Repos:** `~/Documents/Integra GUI` (the change) and
`~/Documents/Experimental Harness` (the cross-check corpus and the record).
**Item:** queue row W6.2 — increment 6's first slice, app half: `VaultHost` answers `vault.links` from
the index it already keeps, `engineIpc.js` advertises the capability, and the two implementations are
cross-checked on one corpus. **spend=$0** (no live model call; the review gate rides the operator's
ChatGPT window).

## Why this tick started from someone else's tree

A W6.2 attempt ran between the lock's epoch (**07:31:08Z**) and its death, leaving the work
uncommitted and the gate's verdict on disk:

- `ops/.build.lock` read `1792222268 lane-1792222268-33621`, mtime 07:31:08Z. At this tick's first
  clock read (**08:30:13Z**) its age was **3583 s** against the 2400 s window → expiry **08:11:08Z**.
- No `pytest`, `package_runtime`, `integra-engine` or `hermes cron` process was alive
  (`ps -eo pid,ppid,lstart,command`), and nothing in either repo had been written since the gate
  report at 07:42:47Z. So the lease was a dead holder's, and taking it over is the legal move.
- `lease_acquire ops/.build.lock lane-1792225929-39231 2400` →
  **`TAKEOVER reason=stale_lease age=3661s`**, rc=0, lock's own token == this tick's. Claim **08:32:09Z**.

## What the dead attempt had already landed on disk (measured, not taken on trust)

- `src/main/vaultLinks.js` (new): `keyOf` / `mentionOf` / `linksIn` / `linksOf`, moved out of
  `vaultIndex.js` by hand + re-exported (that file was at the 400-line ceiling).
- `src/main/vaultIndex.js`: `links()` accessor, `this.listed` declared, a `revision` (sha256 of the
  text) on every record.
- `src/main/vaultHost.js`: `vault.links` answered through `safe(path)` then `index.links(path, limit)`.
- `src/main/engineIpc.js`: `vault.links` added to `session.open`'s capability list.
- `test/vaultLinks.test.js` (new): 10 tests, including a `vm.runInNewContext` drive of the real
  `engineIpc.js` (a stub `Client`, a real `VaultHost` over a real vault) that asserts the capability is
  declared **and** that the op is answered on the wire.
- `tests/test_runtime_links.py` (+1 test, `SHARED`) and the four `tests/test_docs.py` pins 1122 → **1123**.
- `ops/reviews/review-20261017T074247Z.md`: **NEEDS_WORK**, one blocking finding, one non-blocking.

**The finding, reproduced by this tick with the reviewer's own command before anything was changed:**
the app's candidate set for a link's key was built from the index's *parsed records*, and the index
drops a note it could not read — so a link naming two notes the vault holds came back as one definite
destination.

| reading | command | before (reviewer's, 07:42Z) | after (this tick, 08:57Z, fixed tree) |
| --- | --- | --- | --- |
| one twin unreadable | the reviewer's `node <<'JS'` snippet, `VaultIndex.links('Hub.md')` | `{"other":"A/Same.md"}` — no ambiguity, no notice | `{"other":null,"ambiguous":["A/Same.md","B/Same.md"],"unreadable":["B/Same.md"],"note":"1 note(s) could not be read, so what links here is incomplete: B/Same.md"}` |

## The fix

Candidates come from the **listing**, not from the records: `#build()` records the note identities its
walk listed (`this.listed`, `#walk()`'s non-document paths, before any of them is read) and `linksOf`
resolves a link's targets against that set; a listed note with no record is named in `unreadable` and
in the answer's `note`, mirroring `hostnav.links`. Both edges now also carry `at` (the offset of the
link inside its cited span), which the reference host has always carried.

```bash
# re-run the readings (keyless, free)
cd ~/Documents/Integra\ GUI
node --test test/vaultLinks.test.js                     # 12 passed / 0 failed
bash /tmp/wf-falsify.sh; bash /tmp/wf-falsify2.sh       # the two mutations, above
npm run check && npm test                               # check_rc=0, test_rc=0, 926 passed / 0 failed
cd ~/Documents/Experimental\ Harness && .venv/bin/python -m pytest -q   # rc=0, 1123 collected
```

| suite | rc | reading |
| --- | --- | --- |
| app `npm run check` | **0** | `All checks passed.` (400-line ceiling, shortcut bindings, import-map, hidden characters) |
| app `npm test` | **0** | **926 passed / 0 failed / 0 skipped**, 17.3 s (916 before this tick's two new tests) |
| `node --test test/vaultLinks.test.js` | **0** | **12 passed / 0 failed** (10 from the dead attempt + 2 added here) |
| engine `pytest -q` | **0** | **1123 collected** (`--collect-only -q` per-file sum; the four pins were already moved to 1123 by the dead attempt, this tick added and removed no test) |

## Falsification — two mutations, each red on its own assertion, file restored byte for byte

`src/main/vaultLinks.js` md5 **`d27edb1cab7e9508ba2339b3199c4278`** before the first mutation, after the
second, and after the restore (each `cmp` byte-identical against a `/tmp` copy — never `git checkout --`).

| # | mutation | result |
| --- | --- | --- |
| 1 | candidate set back to parsed records (`known.filter((q) => files.has(q))`) — the reviewer's defect | `rc=1`; exactly one failure, **test 11**: `actual 'Twins/One/Same.md'` vs `expected null` — the surviving twin resolves the ambiguity, the defect reproduced on the fixed test |
| 2 | the unreadable branch removed (`if (!record) { continue; }`) | `rc=1`; two failures, **tests 11 and 12** — no `unreadable` list, no notice that the answer is partial |

Restored suite: `node --test test/vaultLinks.test.js` **rc=0**.

## The non-blocking finding: named, not papered over

The reviewer: *"The claimed shared fixture is two independent copies… neither checks the other… edits
can drift while both suites pass. Minimal fix: load one corpus artifact from both suites."* That is
true, and the wording that implied otherwise was **corrected in all three places** rather than left
standing: `vaultLinks.js`'s header, `test/vaultLinks.test.js`'s header, and
`tests/test_runtime_links.py`'s `SHARED` comment now each say the corpus is two hand copies that agree
**by construction**, that they agree today and nothing refuses the day they stop, and that loading a
single corpus from both suites is **queued** (row W6.4). Two repos' suites reading one artifact is its
own change with its own evidence — the split is the lane's rule, not a shortcut around the finding.

## The gate

```
REVIEW_RESULT rc=0 scope=working tree head=Experimental Harness@67215b7 Integra GUI@50ea761
seconds=183 bound=420 timed_out=no dirty=no verdict=MINOR
report=ops/reviews/review-20261017T083653Z.md model=gpt-6.1-sol
```

One round over **both** trees, 183 s, **no blocking findings** (the reviewed working tree carried this
tick's change plus B5's three app files and B6's two bench files, which this tick did not write and
never staged). Two non-blocking findings, quoted verbatim into queue row **W6.5**: the trimmed-span
offset in `mentionOf` (`at` 80 where the link starts at 0 — the engine tool discards `at` today, so it
does not block present behaviour), and the new wire test's unreaped task-store directory. The reviewer's
own suites both read **UNVERIFIED** (engine: 1123 setup errors at `security create-keychain`; its
`npm test` was interrupted at ~155 s), so the whole-suite reading for the app is this tick's own
`npm test` rc=0 / 926 passed, run here.

## What this does not show

- **No model chose a call.** The engine's demo provider picks its tool calls from its own search
  results and never asks for links, so `note_links` being offered and answered on the wire is proven by
  a stubbed provider plus an injected host call, not by a live turn.
- **Nothing was rebuilt, packaged or installed.** The installed `~/Applications/Integra.app` carries an
  engine that predates `e4d3eb6` — W6.3 is exactly that half, and increment 6 is not complete until it
  lands.
- **The two suites still do not read one corpus** (above, W6.4).
- **The reviewer's suite is UNVERIFIED by construction** — its sandbox dies at `tests/conftest.py:23`
  on `security create-keychain`, and its own `npm test` run was interrupted; this tick's own
  `npm test` (rc=0, 926 passed) is the full-suite reading, run here.
- **The screenshots/DOM of any UI are untouched by this change** — `vault.links` is main-process only;
  no renderer file changed, so no smoke or CDP drive is owed by this row.
