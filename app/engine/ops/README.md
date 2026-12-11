# ops/ — the two scheduled lanes

Two independent agents work this repo on a schedule. They are different models from
different vendors, and they never edit each other's files.

| lane | what runs | fires | writes | may touch |
| --- | --- | --- | --- | --- |
| **Build** | Hermes cron job *Decision Plane — Build Tick* | `5 * * * *` (hourly at :05) | `src/`, `tests/`, `bench/`, `docs/`, one commit per tick | everything |
| **Audit** | Hermes cron job *Decision Plane — Codex Audit Tick* → `ops/audit.sh` → `codex exec -m gpt-5.6-sol` | `45 * * * *` (hourly at :45) | `ops/findings/`, `ops/AUDIT_FINDINGS.md`, `ops/AUDIT_STATE.md` | never `src/`/`tests/`/`bench/` |

> **Neither of those two jobs is scheduled right now** (2026-10-16: `hermes cron list` shows no active
> job). They built the M0–M5 decision plane, which is complete, and the apparatus below — the lease, the
> review gate, the pacing arithmetic — is kept because it is what a lane here needs.

## The lane that is live: *Integra — Remaining Workflows Tick*

| lane | what runs | fires | writes | may touch |
| --- | --- | --- | --- | --- |
| **Workflows build** | Hermes cron job *Integra — Remaining Workflows Tick*, id `7495221d3dcf`, pinned to `deepseek-v4.1-flash` on `opencode-go` | `*/30 * * * *` as a **backstop** — each tick chains the next itself (rule 15 in its state file) | `ops/WORKFLOWS_STATE.md`, `ops/WORKFLOWS_LOG.md`, `ops/probes/`, `ops/reviews/`, the plan docs, and both repos' source; one commit per item | both `src/`/`tests/`/`bench/`/`docs/` here **and** `~/Documents/Integra GUI` (which the old lanes never touched) |

Its queue is the operator's scope — P4 plus handoff increments 3–10 — in
`docs/REMAINING_WORKFLOWS_2026-10-16.md`; its memory is `ops/WORKFLOWS_STATE.md` and its per-tick record
is `ops/WORKFLOWS_LOG.md`. It reviews with the gate below and takes the same lease (`ops/.build.lock`), so
a manual session and a tick cannot collide. **Its charter is `ops/REVIEW_CHARTER.md`**, not
`ops/REVIEW_BRIEF.md` — that file is a one-off whole-codebase brief written for an external reviewer,
kept as history.

## Pacing — the chain, not the clock

The cron schedule is no longer the pacer; it is the **backstop**. Each lane starts the next
tick itself, so there is no dead time between runs:

- The build tick's last act (after releasing its lease) is `hermes cron run 844f0fd1e62a`,
  which marks the job for the scheduler's next tick — a ~60s granularity, proven by
  `ops/.tick.lock` moving every minute.
- The audit tick's last act is the same call, because **the build lane stands down for the
  audit's window** and would otherwise idle until the next scheduled fire.
- The build lane refuses to *start* a tick when the audit window is less than 20 minutes away,
  and logs `yielded: audit window`. That lookahead is the tick length: a tick begun later than
  20 minutes before :45 would still be running when the audit starts, and the audit would skip
  on a held lease — which is how the two lanes would starve each other.

`*/30` (build) and `45 */2 * * *` (audit) therefore remain as schedules that mostly *skip* on a
held lease. That is intended: their job is to restart a chain that broke, at a cost of at most
half an hour. **A skipped fire is not a failure** — with the chain live, most fires will skip,
and reading that as "the lane is dead" is the mistake this note exists to prevent.

## Per-tick code review (Codex)

Every build tick reviews **its own diff** before committing:

```bash
bash ops/codex_review.sh                 # review the working tree (what the tick just wrote)
bash ops/codex_review.sh <sha>           # review one commit
bash ops/codex_review.sh --base <sha>    # review <sha>..HEAD
```

`gpt-5.6-sol` via the Codex CLI, working to the charter in `ops/REVIEW_BRIEF.md`. Reports
land in `ops/reviews/review-<stamp>.md` (committed) with the raw event log beside them
(gitignored). The script **always exits 0** and prints a `REVIEW_RESULT` line carrying the
verdict, so a review that failed to run costs a log line rather than the tick.

This is narrower than the audit lane: the review judges *this change* (correctness, do the
tests test it, silent failures, duplicated rules, claims outrunning code, resource leaks),
while the audit lane judges *whole commits against the plan's honesty rules*. The review is a
**gate** — blocking findings are fixed before the commit — whereas the audit produces findings
the next tick picks up.

**It is bounded at 420 s on purpose.** The cron scheduler kills a job whose agent has been
inactive for `HERMES_CRON_TIMEOUT` (default 600 s), so a review that overran would take the
agent with it and orphan codex — which happened once, for 55 minutes, before the audit lane's
pre-step existed. The bound stays below both that watchdog and the terminal timeout the tick
uses. On timeout the report says so rather than pretending to be complete.

Its first run found four real defects in work that had just been called done — including an
end-to-end test that rebuilt the prompt it was meant to inspect and so could not fail.

## Claim audits — a different instrument from the review gate

`ops/codex_review.sh` reviews a **diff**. Some questions cannot be seen in a diff at all: whether a
claim the code makes about itself is true. `ops/claim_audit.sh <brief> [label]` runs the same
bounded Codex CLI over a **brief** instead — a list of claims, each with a falsification recipe —
and writes to `ops/audits/` (the gate owns `ops/reviews/`, the audit lane owns `ops/findings/`).

    sh ops/claim_audit.sh ops/CLAIMS_M1.md m1-core      # CLAIM_AUDIT_BOUND=1800 for a wide brief

Reach for it when a module's *claims* matter more than its last change. The precedent that earned
it: eight gate rounds attacked changes and converged on the same class of hole, while one audit
attacking a written claim ("finite by construction") found a verdict-changing one they had missed
— and this instrument's first run falsified seven of ten claims about the M1 core, including three
places that described the diagnosis rule wrongly.

Two things it has already got wrong, kept here so they are not re-learned:

- **`-o` receives the agent's final *message*.** Never point it at the path you told the agent to
  write its report to: the first run replaced a 17 KB report with a 518-byte summary. It writes to
  `ops/audits/agent-final-*.md` now, and warns when a report is too small for its own contents.
- **A brief's own wording is not evidence.** One claim (`C-009`) was quoted from the brief into the
  claim's *statement* and turned out to be the brief author's shorthand, not the repo's claim;
  check the wording against the artifact before counting a falsification.

## Timing

Two lanes, one 8 GB machine. Both are bounded ticks, and the offsets exist so they
**never run at the same time** — enforced by the leases, not trusted to the clock.

```
:00  build tick starts ····················································
:00  reads the findings table, then the queue; claims ops/.build.lock
:02  lands queue items until **12 minutes** have elapsed (~2-3 items at the
     measured 7.9-min median) — findings first, then the queue in order
:12  ONE round of `ops/codex_review.sh` over the tick's own diff
:16  pytest green → commit per item → write back → release the lease
:18  ── target release, leaving 12 min of slack before the next fire ──
:30  the same tick starts again
:45  audit tick — on even hours only, i.e. every 2 hours ·················
:45  checks ops/.build.lock: held ⇒ logs one line and stops
:46  ops/audit.sh → codex exec review of last_audited_sha..HEAD
:52  verifies the auditor's findings, merges them into AUDIT_FINDINGS.md
:55  updates AUDIT_STATE.md (last_audited_sha = HEAD at audit time)
```

Why the numbers are what they are (measured 2026-09-17 over 9.2 h of running):

- **The bottleneck was the schedule, not the work.** 123 min of measured work inside 549 min
  of wall clock — **22% utilisation, 78% waiting for the next fire.** Median item 7.9 min,
  worst observed 19. The same four items that took four 30-min slots (120 min) took **8 min**
  when run back to back by hand: the work is ~15x faster than the cadence lets it be.
- **So the lever is items per tick, not ticks per hour.** A third fire (`*/20`, ~18-min ticks)
  would fill the hour completely and starve the audit — the arithmetic does not fit. Batching
  to a 12-min work window nearly triples throughput at the same cadence.
- **One item alone, committed before anything else,** when it touches a shared invariant:
  `ops/lease.sh`, a battery in `specs/`, the budget guard in `state.py`, the fixture
  fingerprint in `transport.py`. Those need to stand on their own in review.
- **One review round per tick.** Fix blocking findings, queue the rest verbatim. A second round
  costs more than it catches — an early tick spent two rounds on two low/medium findings — and
  the audit is the backstop.
- **The audit runs every 2 hours** because findings were out-generating fixes: more than half
  the build ticks before this point went to findings rather than to the queue. It still lands
  before the next build tick, so the builder never reads a half-written findings file.
- **A skipped fire is not a failure.** When the audit's window opens while a build tick is still
  running it logs a line and stops, and the next one catches it. The per-commit gate is the
  Codex review inside the tick; the audit is the periodic independent check.

The lease is the safety net for every collision. The offsets above are only the common case.

### Measured, 2026-09-17 (the numbers the offsets are chosen from)

| what | measured | where |
| --- | --- | --- |
| `codex exec` floor (start process, one-line reply) | **5.7 s** | hand-run, `gpt-5.6-sol` |
| audit of the **whole tree** — 13 commits, 36 files | **410 s (6 min 50 s)** | `ops/findings/audit-a8a20ec.md`, run by hand |
| suite replay (`pytest`) | 0.08 s for 89 tests | inside that audit |
| audit exit codes seen | `0` audited, `12` lease held, `11` tracked dirt | hand-run probes |

An incremental audit (one or two commits) is a fraction of the whole-tree cost, so the
nominally 7-minute audit sits inside a 40-minute gap with room to spare. **Re-time from the
tick logs, not from this table** — `ops/BUILD_LOG.md` carries real `mins` per build tick and
`ops/AUDIT_STATE.md` carries real `secs` per audit. If audits start exceeding ~20 minutes,
or build ticks start hitting the 35-minute cap, move both expressions to 2-hourly
(`5 */2 * * *` / `45 */2 * * *`) and keep the 40-minute separation.

## The lease protocol

Two locks, each written first and removed last by its own lane, both self-healing:
a lock older than its threshold is a crashed tick, and is taken over rather than honoured.

| lock | written by | stale after | the other lane does |
| --- | --- | --- | --- |
| `ops/.build.lock` (file, tick epoch) | build tick, at start | 40 min (2400 s) | audit skips the tick |
| `ops/.audit.lock.d` (file, `<epoch> <token>`) | `ops/audit.sh`, on entry | 25 min (1500 s) | a second audit exits 12 |

The audit lease is a **file claimed with `ln`**, which is an atomic test-and-set (it fails if
the name is taken) and which brings the whole lease — owner token included — into the
namespace in that one syscall. That matters because the earlier forms kept a window open:
the first version checked a file and then wrote it (both runs proceed, same report clobbered),
and the second made a directory with `mkdir` and then wrote `owner` inside it, so a contender
could take over a lease that had no owner yet. Both are finding `F-004`; the interleavings
that survived the directory form are pinned by `ops/lease_test.sh` and listed in
`ops/AUDIT_FINDINGS.md`. A *legacy* directory lease is still read and taken over, so a crashed
run on the old form cannot wedge the lane. The build lease stays a plain file on purpose: only
one build tick fires per hour and it is capped at 35 minutes, so a second build cannot arrive;
the file is a marker for the *other* lane, not a mutex. If a build lane ever runs concurrently
by hand, move it to the same `ln` form.

Eviction and release both act on the lease's **identity** (the token inside it), not on its
path: each is one atomic `mv` followed by a re-check of what that `mv` actually moved, so a
contender that judged a lease stale and then lost the race hands the live successor's lease
back (`mv -n`, which cannot clobber) instead of deleting it. Identity alone was not enough —
the re-check still left the *name* free while it ran, and a third contender could claim it, so
both contenders ended up holding. The judge-and-act pair is therefore taken off the race
altogether: every **mutation** of a lease (evict, release) runs under a second file, the
*mutation guard*, claimed with the same one atomic `ln` and holding `<epoch> <pid> <token>`,
and the staleness judgment is re-made inside it. A guard whose pid is still alive cannot be
stolen (`kill -0`), so a contender that arrives mid-critical-section is refused
(`SKIP reason=guard_in_flight`) rather than raced, and no two contenders can both return
success. `ops/lease_test.sh` forces this with a deterministic barrier and three contenders —
pointed at another copy of the library (`LEASE_LIB=… ops/lease_test.sh`) both scenarios fail
against the box-prefix versions, and the pre-`F-004` version fails them with **two** successful
acquisitions (`WON=2`), the auditor's own reproduction.

`ops/audit.sh` manages its own lease, releasing it on any exit, and refuses to run when
**tracked** files are modified — that is the "a build tick is mid-flight" signal.
Untracked files are ignored by that check on purpose: every audit writes its own report
into `ops/findings/`, so counting untracked files as dirt would wedge the lane forever.

Exit codes: `0` audited · `10` nothing new · `11` tracked files modified · `12` another
audit in flight · other non-zero = the auditor failed.

## Why the audit is not the builder checking its own work

The audit lane runs **`gpt-5.6-sol` via the Codex CLI** — a different vendor's model, with
no shared context and no stake in the build lane's story. `ops/AUDIT_BRIEF.md` is its
charter: verify against `docs/PLAN.md`'s milestone text, not against commit messages; run
the suite; check the honesty rules in `README.md`; report `UNVERIFIED` rather than guess.

The auditing *agent* (Hermes) then re-checks the auditor's findings cheaply before recording
them, because a subagent's report is a self-report, not a fact.

## Running a lane by hand

```bash
ops/audit.sh                 # audit every commit since last_audited_sha
ops/audit.sh 627a6a9         # audit 627a6a9..HEAD
ops/audit.sh ALL             # audit the whole tree at HEAD
```

`ops/audit.sh` refuses a dirty tree (exit 11) and exits 10 when there is nothing new to
audit, so it is safe to call between ticks. It never writes outside `ops/findings/`.

## Tuning the cadence

Change the two cron expressions **together** and keep the audit 40 minutes behind the build.
Slower (`5 */2 * * *` / `45 */2 * * *`) if a queue item needs more than 35 minutes or the
machine is thrashing; faster only if `ops/BUILD_LOG.md` shows ticks finishing well inside
the cap. The log's `mins` column is the evidence — re-time from it, not from the plan.
