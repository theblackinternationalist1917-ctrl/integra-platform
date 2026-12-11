#!/usr/bin/env bash
# Independent audit of committed work, run by the Codex CLI on gpt-5.6-sol.
#
#   ops/audit.sh              audit every commit since AUDIT_STATE.md's last_audited_sha
#   ops/audit.sh <sha>        audit <sha>..HEAD
#   ops/audit.sh ALL          audit the whole tree at HEAD (first run / re-audit)
#
# Writes ops/findings/audit-<short-sha>.md (the report) and .jsonl (the raw event log).
# Does not modify any tracked file. Prints one machine-readable AUDIT_RESULT line last.
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO" || exit 2

CODEX="${CODEX_BIN:-/Applications/ChatGPT.app/Contents/Resources/codex}"
MODEL="${CODEX_AUDIT_MODEL:-gpt-5.6-sol}"
STATE="ops/AUDIT_STATE.md"
OUTDIR="ops/findings"
mkdir -p "$OUTDIR"

[ -x "$CODEX" ] || { echo "AUDIT_ERROR codex not executable at $CODEX"; exit 2; }

HEAD_SHA="$(git rev-parse HEAD)"
SHORT="$(git rev-parse --short HEAD)"

# --- leases -------------------------------------------------------------------------
# A second audit on top of a running one would clobber the same report file and fight for
# the same 8 GB, so the lane holds a lease for its whole run. The mechanism lives in
# ops/lease.sh (a file claimed with one atomic `ln`, all of its mutations -- evict and
# release -- serialized behind a mutation guard) so that it can be tested on its own --
# ops/lease_test.sh races eight contenders against it and forces the three-contender
# interleavings. Do not reimplement it here; F-004 was four separate bugs in hand-rolled
# versions of it.
. "$(dirname "${BASH_SOURCE[0]}")/lease.sh"

LOCK="ops/.audit.lock.d"
STALE_AFTER=1500
TOKEN="audit-$$-$(date -u +%s)-${RANDOM}"

LEASE_OUT="$(lease_acquire "$LOCK" "$TOKEN" "$STALE_AFTER")"
LEASE_RC=$?
[ -n "$LEASE_OUT" ] && echo "AUDIT_${LEASE_OUT}"
[ "$LEASE_RC" -ne 0 ] && exit "$LEASE_RC"
trap 'lease_release "$LOCK" "$TOKEN"' EXIT

# Only *tracked* modifications mean a build tick is mid-flight. Untracked files are normal
# here: every audit writes its own report into ops/findings/, and those are not committed
# by this lane.
if [ -n "$(git status --porcelain -uno)" ]; then
  echo "AUDIT_SKIP reason=dirty_tree (tracked files modified; a build tick is mid-flight)"
  git status --porcelain -uno
  exit 11
fi

SINCE="${1:-}"
if [ -z "$SINCE" ]; then
  SINCE="$(sed -n 's/^last_audited_sha:[[:space:]]*//p' "$STATE" 2>/dev/null | head -1 | tr -d ' \r\`')"
fi

if [ -z "$SINCE" ] || [ "$SINCE" = "none" ] || [ "$SINCE" = "ALL" ]; then
  RANGE="ALL"
  SCOPE="the entire repository at HEAD"
else
  if ! git cat-file -e "${SINCE}^{commit}" 2>/dev/null; then
    echo "AUDIT_ERROR unknown sha in $STATE: $SINCE"
    exit 2
  fi
  if [ "$(git rev-parse "$SINCE^{commit}")" = "$HEAD_SHA" ]; then
    echo "AUDIT_NOTHING_TO_DO last_audited_sha=$SINCE == HEAD=$SHORT"
    exit 10
  fi
  RANGE="$SINCE..HEAD"
  SCOPE="commits in \`git log --stat $RANGE\`"
fi

if [ "$RANGE" = "ALL" ]; then
  STAT="$(git log --stat --oneline HEAD | tail -n +1)"
else
  STAT="$(git log --stat --oneline "$RANGE")"
fi
NCOMMITS="$( [ "$RANGE" = "ALL" ] && git rev-list --count HEAD || git rev-list --count "$RANGE" )"

REPORT="$OUTDIR/audit-$SHORT.md"
LOG="$OUTDIR/audit-$SHORT.jsonl"
STAMP="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

read -r -d '' PROMPT <<EOF
You are the independent auditor for this repository. Work strictly to the charter in
ops/AUDIT_BRIEF.md — read it first, then README.md and docs/PLAN.md, then audit.

Audit scope: ${SCOPE}
Range: ${RANGE}
HEAD: ${HEAD_SHA} (${SHORT})
Commits in scope: ${NCOMMITS}
UTC now: ${STAMP}

Commit log with stats for the range:

${STAT}

The queue item each commit was meant to deliver is listed in ops/BUILD_STATE.md; the
previous audit's findings and their status are in ops/AUDIT_FINDINGS.md — check whether
previously reported findings were actually fixed, and say so per finding.

Run the test suite yourself (\`.venv/bin/python -m pytest\`) and report the real counts.
Do not modify any tracked file. Your only output is your report, in the format the brief
specifies.
EOF

echo "AUDIT_START model=$MODEL range=$RANGE head=$SHORT"
START="$(date +%s)"
"$CODEX" exec -m "$MODEL" --sandbox workspace-write --color never --json \
  -C "$REPO" -o "$REPORT" "$PROMPT" >"$LOG" 2>&1 </dev/null
RC=$?
END="$(date +%s)"
SECONDS_TAKEN="$((END - START))"

DIRTY="no"
if [ -n "$(git status --porcelain -uno)" ]; then
  DIRTY="yes"
  {
    echo
    echo "---"
    echo "**AUDIT WARNING:** the auditor modified tracked files. Restore them with"
    echo "\`git checkout -- .\` before the next build tick. Diff:"
    echo '```'
    git status --porcelain -uno
    echo '```'
  } >> "$REPORT"
fi

UNTRACKED="$(git status --porcelain --untracked-files=normal 2>/dev/null | grep '^??' | grep -v '^?? ops/findings/' | head -20)"

if [ ! -s "$REPORT" ]; then
  {
    echo "# Audit $SHORT — FAILED TO PRODUCE A REPORT"
    echo
    echo "codex exited $RC after ${SECONDS_TAKEN}s; raw log: \`$LOG\`"
    tail -n 40 "$LOG" 2>/dev/null
  } > "$REPORT"
fi

echo "AUDIT_RESULT head=$SHORT range=$RANGE rc=$RC seconds=$SECONDS_TAKEN report=$REPORT log=$LOG commits=$NCOMMITS dirty=$DIRTY"
exit "$RC"
