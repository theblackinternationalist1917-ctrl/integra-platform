# Increment 10: can a host see what the procedure store holds? (2026-10-23, tick W11.7)

**Question.** `procedures.*` is reachable over the v2 wire, but is the store *enumerable* by a host
that has not already been told what is in it? Every other read — `versions`, `lessons`, `evidence`,
`adopted` — keys on a procedure name, and `procedures.inspect` required that name.

**Answer.** It was not. A caller with no name had no request to make, so no surface (a settings
page, a scheduler, an assistant turn) could show a person what procedures exist or which version is
adopted. `procedures.inspect` with the name **absent** now answers the index; with the name present
it answers the history exactly as before; with the name **present and null** it is still refused, so
a caller's empty variable cannot read as "show me everything".

## The reading

| request | before | after |
| --- | --- | --- |
| `procedures.inspect` (no `procedure`) | error: `procedure must be the procedure whose history is asked for` | `{procedures: [...], count: N}` |
| `procedures.inspect {procedure: "triage"}` | history | history (unchanged) |
| `procedures.inspect {procedure: null}` | error | error (unchanged) |

Each index row carries `procedure`, `versions`, `adopted` (`candidate`, `version`, `digest`) or
`null`, `candidates`, `rejected`, `rolled_back`, `evidence`. Every figure is counted off the live
version records and the live evidence list, never kept beside them, so a rollback moves `adopted`
back and increments `rolled_back` in the same read.

## The falsifications (each red on its own named test, files restored md5-identical)

| mutation | test that went red |
| --- | --- |
| `if 'procedure' not in message` → `if not message.get('procedure')` (null read as "list all") | `test_a_named_null_procedure_is_refused_rather_than_read_as_list_everything` |
| the index branch made unreachable (`if False`) | `test_the_wire_lists_the_store_to_a_caller_that_has_not_been_told_what_is_in_it` |
| `evidence` figure hard-coded to `0` | `test_the_index_names_what_the_store_holds_rather_than_needing_to_be_told` |
| `adopted` read from the last version instead of the adopted one | `test_the_index_figures_follow_a_rollback_rather_than_a_running_total` |

Restored `procedures_protocol.py` md5 `d26dfe9538f474c89b76c4a79fdf2f03` and `procedures.py` md5
`9faebfd47e0f54708f6fa73b89a7da48`, both compared against copies taken of the fixed bytes.

## What this does not show

- **No host calls it yet.** Nothing in the app or the work-order dispatcher lists, compares, adopts
  or rolls back a procedure, so no packaged behaviour moved, nothing was rebuilt, packaged or
  installed, and the increment stays in progress. The index is the request such a surface needs
  first, not the surface.
- **It is a summary, not the history.** Which cases a procedure should be measured on, and whether
  a procedure should be adopted at all, remain the host's decisions — the store records and refuses,
  it does not choose.
- **Reachability was measured over a temporary store through `Server.dispatch`**, not through an
  installed app's engine: the same op, one layer down.

## Re-run

```
cd ~/Documents/Experimental\ Harness
.venv/bin/python -m pytest tests/test_runtime_procedures.py tests/test_runtime_procedures_wire.py -q
```
