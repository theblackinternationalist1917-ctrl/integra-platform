#!/bin/sh
# Run a bounded, independent CLAIM audit with the Codex CLI and write a report.
#
# Same shape as ops/codex_review.sh -- bounded, always exits 0, one result line -- but scoped
# to a brief instead of a diff, because some questions are about claims no diff can show. The
# distinction that earned this tool: the eight review rounds attacked *diffs* and kept finding
# holes of the same kind, while the one audit that attacked a *written claim* ("finite by
# construction") found a verdict-changing hole the rounds had missed.
#
# Usage:  sh ops/claim_audit.sh ops/CLAIMS_M1.md [label]
#         CLAIM_AUDIT_BOUND=1800 sh ops/claim_audit.sh … # longer window for a wide brief
#
# Reports land in ops/audits/ (the gate owns ops/reviews/, the audit lane owns ops/findings/).
set -eu

REPO="$(cd "$(dirname "$0")/.." && pwd)"
CODEX="${CODEX:-/Applications/ChatGPT.app/Contents/Resources/codex}"
MODEL="${CODEX_MODEL:-gpt-5.6-sol}"
BOUND="${CLAIM_AUDIT_BOUND:-900}"

BRIEF="${1:?usage: $0 <brief file> [label]}"
LABEL="${2:-$(basename "$BRIEF" .md)}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$REPO/ops/audits"
REPORT="$OUT/claim-audit-$LABEL-$STAMP.md"
LOG="$REPORT.jsonl"
mkdir -p "$OUT"

PROMPT="$(cat "$BRIEF")

---

Repository: $REPO
Now: $(date -u +%Y-%m-%dT%H:%MZ)
Your report goes to: $REPORT — create it; it is the only file you may write.
The suite must be run keyless and offline: \`env -u TYPESAFE_API_KEY -u OPENCODE_GO_API_KEY .venv/bin/python -m pytest\`.
"

echo "claim audit: brief=$BRIEF label=$LABEL bound=${BOUND}s model=$MODEL"
START="$(date +%s)"
# `-o` receives codex's FINAL MESSAGE, so it must NOT be the path the agent is told to write
# its report to: doing both clobbered a 17 KB report with a 518-byte summary on the first
# run (recovered from the event log; see the note at the top of that report).
"$CODEX" exec -m "$MODEL" --sandbox workspace-write --color never --json \
  -C "$REPO" -o "$OUT/agent-final-$LABEL-$STAMP.md" "$PROMPT" >"$LOG" 2>&1 </dev/null &
PID=$!
# The watchdog's stdio goes to /dev/null so an orphaned `sleep` cannot hold this script's
# caller open for the whole bound (a defect ops/codex_review.sh had and this mirrors the fix).
( sleep "$BOUND"; if kill -0 "$PID" 2>/dev/null; then kill -TERM "$PID" 2>/dev/null; sleep 5; kill -9 "$PID" 2>/dev/null; fi ) >/dev/null 2>&1 &
GUARD=$!
wait "$PID"; RC=$?
kill "$GUARD" 2>/dev/null
wait "$GUARD" 2>/dev/null
pkill -P "$$" -f "^sleep " 2>/dev/null || true
SECS=$(( $(date +%s) - START ))
TIMED_OUT=no
[ "$SECS" -ge "$BOUND" ] && TIMED_OUT=yes

# The reviewer's markdown uses hard breaks (trailing spaces), which make a committed report a
# `git diff --check` failure. Normalise on the way in.
if [ -s "$REPORT" ]; then
  sed 's/[[:space:]]*$//' "$REPORT" > "$REPORT.tmp" && mv "$REPORT.tmp" "$REPORT"
elif [ "$RC" != 0 ]; then
  {
    echo "# Claim audit $LABEL — NO REPORT PRODUCED"
    echo
    echo "codex exited $RC after ${SECS}s (bounded at ${BOUND}s, timed_out=${TIMED_OUT})."
    echo "Raw event log: \`$LOG\`"
    echo
    echo '```'
    tail -n 20 "$LOG" 2>/dev/null
    echo '```'
  } > "$REPORT"
fi

FALSIFIED="$(grep -c 'FALSIFIED' "$REPORT" 2>/dev/null || echo 0)"
# A report that exists but is tiny while the agent's final message says it is complete means
# something replaced it -- say so at the top of the file rather than leaving a plausible stub.
BYTES="$(wc -c < "$REPORT" 2>/dev/null | tr -d ' ')"
if [ "${BYTES:-0}" -lt 2000 ] && grep -q 'audit complete' "$OUT/agent-final-$LABEL-$STAMP.md" 2>/dev/null; then
  { echo "<!-- WARNING: this report is ${BYTES} bytes, but the agent's final message reports a"
    echo "     completed audit. It may have been overwritten; check the event log $LOG. -->"
    echo
    cat "$REPORT"
  } > "$REPORT.warned" && mv "$REPORT.warned" "$REPORT"
fi
echo "CLAIM_AUDIT_RESULT rc=$RC label=$LABEL seconds=$SECS bound=$BOUND timed_out=$TIMED_OUT falsified=$FALSIFIED report=$REPORT"
exit 0
