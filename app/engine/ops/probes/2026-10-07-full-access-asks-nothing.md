# Full access asks nothing — 2026-10-07 10:17:00Z

**Question:** with a verifier that objects to a change, does a full-access turn still stop and ask?
The product showed an accepted-change card carrying *"The verifier could not account for this change"*,
so the mode people choose to stop being asked about was asking.

**Answer: no.** Every note the model proposed was written to the vault, each objection travelled with
the write, and nothing was left waiting for acceptance. Sandbox is unchanged — the same three notes
are staged and none is written.

## The probe

`/tmp/integra-repro/engine_turn_e2e.py` drives the engine the way a host does: JSONL v2 over stdio,
answering `vault.search`/`vault.read`/`vault.apply` against a real temporary vault, with the demo
provider, so no key and no spend. `INTEGRA_DEMO_DOUBT=1` (added with this change) makes the demo judge
object to every edit — the demo lane could not object before, which is why the warning paths had no
keyless end-to-end cover.

```sh
cd ~/Documents/Experimental Harness
E2E_ENGINE="dist/runtime-20261007-noask2/integra-engine/integra-engine" \
  .venv/bin/python /tmp/integra-repro/engine_turn_e2e.py
```

| permissions | verifier | proposals | applied | written on disk | proposals carrying the objection |
|---|---|---|---|---|---|
| sandbox | agrees | 3 | 0 | 0 | 0/3 |
| full access | agrees | 3 | 3 | 3 | 0/3 |
| sandbox | objects | 3 | 0 | 0 | 3/3 |
| full access | **objects** | 3 | **3** | **3** | **3/3** |

The last row is what this report is about; against the previous engine it reads `applied=0`,
`on disk=0`, with the objection presented as a question. The same case at unit level is
`tests/test_runtime.py::test_full_access_writes_what_the_verifier_cannot_account_for_and_says_so`
(a `Doubts` judge), which fails against the previous engine and passes against this one.

## What this does not show

* It does not show the *model* choosing to write: there is no provider key on this machine, so the
  turns are the demo provider's. What is measured is the engine's behaviour given those tool calls,
  and the wire events a host sees.
* The GUI's applied card is not driven here. The heading it prints is a function of `applied`
  (`src/renderer/js/assistant.js`, `warningHeading`), unit-tested in `test/assistantWarnings.test.mjs`,
  on the same `textContent` path the review card's warnings already use.
* The installed app was verified separately: the engine's md5 against this artifact, the bundle's
  `src/` against `git archive HEAD`, and the pointer smoke against the installed binary.
