#!/usr/bin/env bash
# Codex code review of ONE build tick's own diff, bounded so it can never outlive the tick.
#
#   ops/codex_review.sh                 review the working tree (uncommitted changes)
#   ops/codex_review.sh <sha>           review commit <sha>
#   ops/codex_review.sh --base <sha>    review <sha>..HEAD
#
# A tick that changes both repositories reviews both trees in one call (the change is one change):
#   CODEX_REVIEW_REPOS="$HOME/Documents/Experimental Harness:$HOME/Documents/Integra GUI" \
#     bash ops/codex_review.sh
#
# **Configuration is resolved, not assumed.** Two of these drifted and nothing noticed until a lane
# died on them: the ChatGPT bundle now ships its binary as `codex-cli/bin/codex` (the old path made
# every review exit `error=codex-not-found` without a line in any record), and the model is whatever
# `~/.codex/config.toml` names rather than a literal here. Env, all optional:
#   CODEX_BIN  CODEX_REVIEW_MODEL  CODEX_REVIEW_BOUND  CODEX_REVIEW_REPO  CODEX_REVIEW_REPOS
#   CODEX_REVIEW_BRIEF  CODEX_REVIEW_SUITE  CODEX_REVIEW_SANDBOX  CODEX_REVIEW_DIFF_CAP
#
# Always exits 0: a review that failed to run is information, not a reason to lose the tick.
# The verdict and the report path ride in the REVIEW_RESULT line for the agent to read.
#
# Why the bound matters: the cron scheduler kills a job whose *agent* has been inactive for
# HERMES_CRON_TIMEOUT (default 600s, cron/scheduler.py). A review that outlives that gets the
# agent killed and orphans codex — which happened once already at 55 minutes. So the bound
# here (420s default) must stay comfortably below both the agent's watchdog and the terminal
# timeout the caller uses. If the bound trips, the report says so instead of lying.
set -uo pipefail

REPO="${CODEX_REVIEW_REPO:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
cd "$REPO" || exit 0

resolve_codex() {
  if [ -n "${CODEX_BIN:-}" ]; then printf '%s\n' "$CODEX_BIN"; return; fi
  local p
  for p in "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex" \
           "/Applications/ChatGPT.app/Contents/Resources/codex" \
           "$HOME/.codex/bin/codex"; do
    if [ -x "$p" ]; then printf '%s\n' "$p"; return; fi
  done
  command -v codex 2>/dev/null || true
}
resolve_model() {
  if [ -n "${CODEX_REVIEW_MODEL:-}" ]; then printf '%s\n' "$CODEX_REVIEW_MODEL"; return; fi
  local m
  m="$(sed -n 's/^model[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$HOME/.codex/config.toml" 2>/dev/null | head -1)"
  printf '%s\n' "${m:-gpt-6.1-sol}"
}

CODEX="$(resolve_codex)"
MODEL="$(resolve_model)"
BOUND="${CODEX_REVIEW_BOUND:-420}"
SANDBOX="${CODEX_REVIEW_SANDBOX:-workspace-write}"
BRIEF="${CODEX_REVIEW_BRIEF:-$REPO/ops/REVIEW_CHARTER.md}"
SUITE="${CODEX_REVIEW_SUITE:-.venv/bin/python -m pytest}"
OUTDIR="$REPO/ops/reviews"
DIFF_CAP="${CODEX_REVIEW_DIFF_CAP:-450000}"   # bytes of diff handed over

# The trees under review. One by default (this repo); a tick spanning two repos names both,
# colon-separated.
TREES=()
if [ -n "${CODEX_REVIEW_REPOS:-}" ]; then
  IFS=':' read -r -a TREES <<<"$CODEX_REVIEW_REPOS"
else
  TREES=("$REPO")
fi

mkdir -p "$OUTDIR"

[ -x "$CODEX" ] || { echo "REVIEW_RESULT error=codex-not-found path=$CODEX"; exit 0; }
[ -f "$BRIEF" ] || echo "REVIEW_NOTE brief-missing path=$BRIEF"

MODE="${1:-uncommitted}"
# --- what is under review -------------------------------------------------------------
# `git diff HEAD` alone would review a tick's *modifications* and silently omit every file it
# created — in this work that is most of a tick. Untracked files are rendered as new-file diffs.
collect_tree() {
  local root="$1" out=""
  root="$(git -C "$1" rev-parse --show-toplevel 2>/dev/null)" || { printf ''; return; }
  case "$MODE" in
    uncommitted)
      out="$(git -C "$root" diff HEAD)"
      local f
      while IFS= read -r f; do
        [ -n "$f" ] || continue
        if [ "$(wc -c <"$root/$f" 2>/dev/null || echo 0)" -gt 200000 ]; then
          out+=$'\n'"--- untracked and too large to review: $f"$'\n'
          continue
        fi
        out+=$'\n'"$(git -C "$root" --no-pager diff --no-index -- /dev/null "$root/$f" 2>/dev/null)"
      done < <(git -C "$root" ls-files --others --exclude-standard)
      ;;
    --base)  out="$(git -C "$root" diff "${2:?--base needs a sha}..HEAD")" ;;
    *)       out="$(git -C "$root" show "$1" 2>/dev/null || git -C "$root" show "$MODE")" ;;
  esac
  printf '%s' "$out"
}

DIRTY_SET=""
DIFF=""
HEADLINE=""
for t in "${TREES[@]}"; do
  root="$(git -C "$t" rev-parse --show-toplevel 2>/dev/null)" || continue
  part="$(collect_tree "$root" "${2:-}")"
  DIFF+=$'\n\n'"=== ${root} ==="$'\n'"${part}"
  DIRTY_SET+="$(git -C "$root" status --porcelain -uno)"$'\n'
  HEADLINE+="${root##*/}@$(git -C "$root" rev-parse --short HEAD 2>/dev/null) "
done

if [ "$MODE" = uncommitted ] && [ -z "$(printf '%s' "$DIRTY_SET" | tr -d '[:space:]')" ] \
   && [ -z "$(printf '%s' "$DIFF" | tr -d '[:space:]')" ]; then
  echo "REVIEW_RESULT rc=10 scope=working-tree note=nothing-to-review"
  exit 0
fi
# The label the reviewer reads has to name the range it is actually being shown. It read `--base`
# literally once and went looking for the range itself — it ran `git diff --name-only HEAD`, compared
# that against the (dirtier) working tree, and filed a blocking "review scope is UNVERIFIED" against
# a diff that was in fact exactly the range asked for.
case "$MODE" in
  uncommitted) SCOPE="working tree" ;;
  --base)      SCOPE="${2:-?}..HEAD" ;;
  *)           SCOPE="commit $MODE" ;;
esac

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
REPORT="$OUTDIR/review-$STAMP.md"
LOG="$OUTDIR/review-$STAMP.jsonl"

DIFF_CUT="$DIFF"
if [ "$(printf '%s' "$DIFF" | wc -c)" -gt "$DIFF_CAP" ]; then
  DIFF_CUT="$(printf '%s' "$DIFF" | head -c "$DIFF_CAP")"
  DIFF_CUT+=$'\n\n[TRUNCATED at '"$DIFF_CAP"' bytes — the reviewer did not see the rest of this diff]'
fi

# The prompt is assembled with printf, and every piece is passed as an *argument*. The diff is a
# tick's own source: it contains backticks, `$(…)` and `$VAR`, and an unquoted heredoc expands — and
# therefore **executes** — them in this shell before the reviewer ever sees them. Measured
# 2026-10-16: a patch that added `npm run check && npm test` and `security create-keychain` to the
# weight text ran both here (`npm error code ENOENT` for the harness, which has no package.json, so
# harmless that time) and handed the reviewer a mangled prompt — and the pre-existing `<<EOF` had
# the same hole for any diff carrying shell syntax in a test or a doc.
read -r -d '' INTRO <<'EOF'
You are the code reviewer for one build tick's own diff. Work strictly to the charter named below —
read it first, then the plan row the change claims to discharge (ops/WORKFLOWS_STATE.md names it),
then review the diff below. You are read-only: do not modify, stage, commit or revert anything.
EOF
read -r -d '' RULES <<'EOF'
Run the suites yourself and report what they actually say — the suite command is named above, and for
the GUI repository named in a diff heading, `npm run check && npm test` there. Judge the diff against
its own claims and say UNVERIFIED rather than guessing.

What this sandbox allows, so that a sandbox limit is not filed as a defect: the suite's keychain-backed
fixture (tests/conftest.py) cannot create a keychain in here — a run that dies with `security
create-keychain` is the sandbox, not the change. Report such a suite as UNVERIFIED, never as a blocking
finding and never as evidence that the change is broken. Python snippets, single test files that do not
use that fixture, and reading any file are all available. The lane that wrote this diff gates every
commit on the suite's own exit code; the judgement wanted here is the one the suite cannot make.
EOF
PROMPT="$(printf '%s\n\nCharter: %s\nSuite command: %s\nUnder review: %s (%s)\nUTC now: %s\n\n%s\n\nThe diff:\n\n%s\n' \
  "$INTRO" "$BRIEF" "$SUITE" "$SCOPE" "$HEADLINE" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$RULES" "$DIFF_CUT")"

# --- bounded run ----------------------------------------------------------------------
# Snapshot the dirty *set* before launching: in uncommitted mode the tree is supposed to be
# dirty, so only a change during the run is evidence of interference.
BEFORE_STATUS="$DIRTY_SET"
START="$(date +%s)"
"$CODEX" exec -m "$MODEL" --sandbox "$SANDBOX" --color never --json \
  -C "$REPO" -o "$REPORT" "$PROMPT" >"$LOG" 2>&1 </dev/null &
PID=$!
# The guard's own stdio goes to /dev/null on purpose: `kill $GUARD` terminates the subshell
# but a plain `sleep` child survives it, and an inherited stdout would keep the caller's pipe
# open for the whole bound. Observed: codex failed in 5 s and the calling lane still waited
# 420 s, which is indistinguishable from a hang.
( sleep "$BOUND"; if kill -0 "$PID" 2>/dev/null; then kill -TERM "$PID" 2>/dev/null; sleep 5; kill -9 "$PID" 2>/dev/null; fi ) >/dev/null 2>&1 &
GUARD=$!
wait "$PID"; RC=$?
kill "$GUARD" 2>/dev/null
wait "$GUARD" 2>/dev/null
# If the guard's `sleep` outlived the subshell it is holding nothing but /dev/null, but it
# still costs a process for the rest of the bound -- reap it.
pkill -P "$$" -f "^sleep " 2>/dev/null || true
SECS=$(( $(date +%s) - START ))
TIMED_OUT=no
[ "$SECS" -ge "$BOUND" ] && TIMED_OUT=yes

# --- the reviewer must not have touched the tree --------------------------------------
# In `uncommitted` mode the working tree is SUPPOSED to be dirty -- that is what is under
# review. So compare the dirty *set* before and after rather than testing for dirt: a review
# that flags the caller's own staged work is a false accusation.
DIRTY="no"
AFTER_STATUS=""
for t in "${TREES[@]}"; do
  root="$(git -C "$t" rev-parse --show-toplevel 2>/dev/null)" || continue
  AFTER_STATUS+="$(git -C "$root" status --porcelain -uno)"$'\n'
done
if [ "$AFTER_STATUS" != "$BEFORE_STATUS" ]; then
  DIRTY="yes"
  {
    echo
    echo "---"
    echo "**REVIEW WARNING:** tracked files changed *during* the review, beyond what was"
    echo "already modified when it started. If a build tick was mid-edit that is the tick's"
    echo "work; otherwise restore with \`git checkout -- .\` and re-review."
    echo '```'
    echo "before: ${BEFORE_STATUS:-(clean)}"
    echo "after:  ${AFTER_STATUS:-(clean)}"
    echo '```'
  } >> "$REPORT"
fi

if [ ! -s "$REPORT" ]; then
  {
    echo "# Review $SCOPE — NO REPORT PRODUCED"
    echo
    echo "codex exited $RC after ${SECS}s (bounded at ${BOUND}s, timed_out=${TIMED_OUT})."
    echo "Raw event log: \`$LOG\`"
    echo
    echo '```'
    tail -n 30 "$LOG" 2>/dev/null
    echo '```'
  } > "$REPORT"
fi

# The reviewer's header ends its lines with a markdown hard break (trailing spaces), which
# makes every generated report a `git diff --check` failure the moment it is committed.
# Normalise on the way in rather than cleaning up afterwards each time.
if [ -s "$REPORT" ]; then
  sed 's/[[:space:]]*$//' "$REPORT" > "$REPORT.tmp" && mv "$REPORT.tmp" "$REPORT"
fi

VERDICT="$(grep -m1 -E '^verdict:' "$REPORT" 2>/dev/null | sed 's/^verdict:[[:space:]]*//' | tr -d '\r')"
echo "REVIEW_RESULT rc=$RC scope=${SCOPE} head=${HEADLINE% } seconds=$SECS bound=$BOUND timed_out=$TIMED_OUT dirty=$DIRTY verdict=${VERDICT:-unknown} report=$REPORT model=$MODEL bin=$CODEX"
exit 0
