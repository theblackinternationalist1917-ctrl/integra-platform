#!/usr/bin/env bash
# Concurrency test for ops/lease.sh. This is the evidence F-004 asks for.
#
# Two halves:
#   1. Eight properties raced with 8 simultaneous contenders -- exactly one *holder* over a
#      stale lease (both the current file form and a legacy directory), exactly one over a
#      free name even when another contender has prepared a claim, nobody over a fresh, a
#      mid-acquisition or an unreadable lease, and only the owner can release. Each
#      contender reports and then holds until the parent has read all of them, so a winner
#      never releases mid-measurement and a late-starting shell cannot acquire a lease the
#      first winner had legitimately released and be counted as a second winner.
#   2. The interleavings the auditor actually reproduced, forced open with a deterministic
#      barrier (the window that makes them dangerous is *inside* a check-then-act pair, so a
#      race that starts all contenders at once can never reach it). The barrier stops a
#      contender on the first `mv` it makes -- which on this library is inside the critical
#      section that mutates the lease -- until the test says go, and a *second* contender is
#      then let loose at the same lease. The assertion is the one F-004 asks for: A and C
#      cannot both return success, and no rival may take a lease while the holder of the
#      mutation guard is between reading it and acting on it.
#
# The setups and assertions are written for whichever lease form the library under test
# uses, so this file can be pointed at another copy of the library:
#
#   ops/lease_test.sh                                       exit 0 = every property holds
#   LEASE_LIB=<pre-fix lease.sh> ops/lease_test.sh          half 2 FAILS against it
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export LEASE_LIB="${LEASE_LIB:-$HERE/lease.sh}"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
FAIL=0

# The token of a lease, whichever form it is in: a file holding "<epoch> <token>", or a
# legacy directory holding that line in <dir>/owner.
lease_token() {
  if [ -d "$1" ]; then awk 'NR==1{print $2}' "$1/owner" 2>/dev/null
  else awk 'NR==1{print $2}' "$1" 2>/dev/null
  fi
}
stale_dir()  { mkdir -p "$1"; printf '%s %s\n' "$(( $(date -u +%s) - 2000 ))" "$2" > "$1/owner"; }

. "$LEASE_LIB"

# A stale (or fresh) lease in whatever form the library under test uses: let it claim the
# name, then age the lease it made. That keeps every setup usable against another copy of
# the library, which is what makes the falsification run meaningful.
stale_any() {
  lease_acquire "$1" "$2" 1500 >/dev/null 2>&1
  if [ -d "$1" ]; then printf '%s %s\n' "$(( $(date -u +%s) - 2000 ))" "$2" > "$1/owner"
  else printf '%s %s\n' "$(( $(date -u +%s) - 2000 ))" "$2" > "$1"
  fi
}
fresh_any() { lease_acquire "$1" "$2" 1500 >/dev/null 2>&1; }

contender_src='
set -uo pipefail
. "$LEASE_LIB"
out="$(lease_acquire "$1" "tok-$2-$$" "$3")"; rc=$?
if [ "$rc" -eq 0 ]; then echo WON >> "$4"; else echo "LOST ${out}" >> "$4"; fi
# Report, then hold until the parent has read every contender: a winner must not release
# while the race is still being measured.
i=0
while [ ! -f "$5" ] && [ "$i" -lt 500 ]; do sleep 0.02; i=$((i+1)); done
if [ "$rc" -eq 0 ]; then lease_release "$1" "tok-$2-$$"; fi
'

race() { # $1 = number of contenders, $2 = mode
  local lock="$TMP/$2.lock.d" res="$TMP/$2.results" go="$TMP/$2.go" i lines
  :
  > "$res"
  rm -f "$go"
  case "$2" in
    stale)   stale_any  "$lock" dead-owner ;;      # a stale lease, in the library's own form
    staleld) stale_dir  "$lock" dead-owner ;;      # legacy form: a stale directory lease
    fresh)   fresh_any  "$lock" live-owner ;;
    noowner) mkdir -p "$lock" ;;                   # legacy directory, owner file never written
    claims)  : > "$lock.claim.somebody" ;;         # a contender prepared a claim, never linked it
    absent)  : ;
  esac
  for i in $(seq 1 "$1"); do
    bash -c "$contender_src" _ "$lock" "$i" "${4:-1500}" "$res" "$go" &
  done
  i=0; lines=0
  while [ "$lines" != "$1" ] && [ "$i" -lt 500 ]; do
    sleep 0.02; i=$((i+1))
    lines="$(wc -l < "$res" 2>/dev/null | tr -d ' ')"; lines="${lines:-0}"
  done
  : > "$go"
  wait
  echo "$res"
}

check() { # $1 label, $2 expected winners, $3 results file
  local won; won="$(grep -c '^WON' "$3" 2>/dev/null || true)"
  won="${won:-0}"
  if [ "$won" = "$2" ]; then
    echo "  PASS  $1 — winners=$won (expected $2)"
  else
    echo "  FAIL  $1 — winners=$won (expected $2)"; FAIL=1
  fi
}

echo "ops/lease.sh concurrency properties"
r="$(race 8 stale)";    check "8 contenders over a STALE lease -> exactly one holds it" 1 "$r"
r="$(race 8 staleld)";  check "8 contenders over a STALE legacy DIRECTORY lease -> exactly one holds it" 1 "$r"
r="$(race 8 fresh)";    check "8 contenders vs a FRESH lease      -> nobody" 0 "$r"
r="$(race 8 noowner)";  check "8 contenders vs a MID-ACQUISITION legacy dir (no owner file) -> nobody" 0 "$r"
r="$(race 8 claims)";   check "8 contenders vs a free name with a prepared claim file lying around -> exactly one" 1 "$r"
r="$(race 8 absent)";   check "8 contenders vs no lease           -> exactly one holds it" 1 "$r"

# Nothing may be left behind by a contender, in any outcome. (The `claims` race plants one
# on purpose, so it is not in the glob.) The guard is part of the mechanism now, so its
# scratch files are checked too: a live run must not leak one.
leftovers=0
for pat in claim guard; do
  n="$(ls -d "$TMP"/{stale,staleld,fresh,noowner,absent}.lock.d.$pat* 2>/dev/null | wc -l | tr -d ' ')"
  leftovers=$((leftovers + ${n:-0}))
done
if [ "${leftovers:-1}" = "0" ]; then
  echo "  PASS  no claim or guard file was left behind by any contender"
else
  echo "  FAIL  $leftovers claim/guard file(s) left behind"; FAIL=1
fi

# The property that matters most: a run must not be able to delete a lease it does not own.
LOCK="$TMP/owner.lock.d"
lease_acquire "$LOCK" "real-owner" 1500
lease_release "$LOCK" "impostor"           # must be a no-op
if [ -e "$LOCK" ]; then
  echo "  PASS  a non-owner cannot release the lease"
else
  echo "  FAIL  a non-owner released the lease"; FAIL=1
fi
lease_release "$LOCK" "real-owner"
if [ -e "$LOCK" ]; then
  echo "  FAIL  the owner could not release its own lease"; FAIL=1
else
  echo "  PASS  the owner releases its own lease"
fi

# --- the interleavings the auditor reproduced (F-004) ---------------------------------
# The races above all start their contenders at the same instant, so no contender is ever
# paused *between* the statement that reads the lease and the statement that acts on it --
# which is exactly where both defects live. These two pause it there on purpose, and then
# run a second and a third contender against the same lease.
#
# The remedy under test is not another identity re-check: a lease that is *mutated* is
# mutated under a guard (see ops/lease.sh), so a contender whose rival is mid-critical-section
# is refused instead of raced. The barrier pauses the slow contender on the first `mv` it
# makes, which is inside that critical section.

paused_common='
set -uo pipefail
. "$LEASE_LIB"
__barrier() {
  [ -n "${BARRIER_READY:-}" ] || return 0
  : > "$BARRIER_READY"
  local i=0
  while [ ! -f "${BARRIER_GO:-/nonexistent}" ] && [ "$i" -lt 500 ]; do sleep 0.02; i=$((i+1)); done
}
case "${BARRIER_SYSCALL:-none}" in
  mv) mv() { __barrier; command mv "$@"; } ;;
  rm) rm() { __barrier; command rm "$@"; } ;;
esac
'

wait_for() { # $1 = file to appear
  local i=0
  while [ ! -f "$1" ] && [ "$i" -lt 500 ]; do sleep 0.02; i=$((i+1)); done
  [ -f "$1" ]
}

echo
echo "F-004 interleaving (1): a takeover in progress must exclude every other contender"
echo "  (the auditor's three-contender case: B pauses mid-eviction, A and C arrive)"
L1="$TMP/take.lock.d"; R1="$TMP/take"
stale_any "$L1" dead-owner
BARRIER_READY="$R1.ready" BARRIER_GO="$R1.go" BARRIER_SYSCALL=mv \
  LOCK_PATH="$L1" LEASE_HOLDER=slow-B STALE_AFTER=1500 RC_FILE="$R1.rc" OUT_FILE="$R1.out" \
  bash -c "$paused_common
out=\"\$(lease_acquire \"\$LOCK_PATH\" \"\$LEASE_HOLDER\" \"\$STALE_AFTER\")\"; rc=\$?
printf '%s\n' \"\$rc\" > \"\$RC_FILE\"; printf '%s\n' \"\$out\" > \"\$OUT_FILE\"" &
SLOW=$!
if wait_for "$R1.ready"; then
  A1_OUT="$(lease_acquire "$L1" "fast-A" 1500)"; A1_RC=$?
  A1_OWNER="$(lease_token "$L1")"
  C1_OUT="$(lease_acquire "$L1" "fast-C" 1500)"; C1_RC=$?
  C1_OWNER="$(lease_token "$L1")"
  : > "$R1.go"                       # let the slow contender resume
  wait "$SLOW"
  B1_RC="$(cat "$R1.rc" 2>/dev/null)"; B1_OUT="$(cat "$R1.out" 2>/dev/null)"
  FINAL1="$(lease_token "$L1")"
  WON1=0
  for rc in "$A1_RC" "$B1_RC" "$C1_RC"; do [ "$rc" = 0 ] && WON1=$((WON1 + 1)); done
  if [ "$A1_RC" != 0 ] && [ "$C1_RC" != 0 ] && [ "$WON1" = 1 ] && [ "$B1_RC" = 0 ] \
     && [ "$FINAL1" = "slow-B" ] && [ "$A1_OWNER" != "fast-A" ] && [ "$C1_OWNER" != "fast-C" ] \
     && [ ! -e "$L1.guard" ] && [ ! -e "$L1.dead.slow-B" ]; then
    echo "  PASS  exactly one contender returned success (B), A and C were refused"
    echo "        (A rc=$A1_RC: ${A1_OUT:-none} | C rc=$C1_RC: ${C1_OUT:-none} | B rc=0: ${B1_OUT:-none})"
  else
    echo "  FAIL  WON=$WON1 (expected 1) FINAL_OWNER=${FINAL1:-none} A_RC=${A1_RC:-none} C_RC=${C1_RC:-none} B_RC=${B1_RC:-none} A_OWNER=${A1_OWNER:-none} C_OWNER=${C1_OWNER:-none}"
    FAIL=1
  fi
else
  echo "  FAIL  the barrier never fired — the scenario did not run"; FAIL=1
  kill "$SLOW" 2>/dev/null
fi

echo
echo "F-004 interleaving (2): a delayed release must not remove a successor's lease"
L2="$TMP/release.lock.d"; R2="$TMP/release"
stale_any "$L2" owner-A
BARRIER_READY="$R2.ready" BARRIER_GO="$R2.go" BARRIER_SYSCALL=mv \
  LOCK_PATH="$L2" LEASE_HOLDER=owner-A \
  bash -c "$paused_common
lease_release \"\$LOCK_PATH\" \"\$LEASE_HOLDER\"" &
SLOWREL=$!
if wait_for "$R2.ready"; then
  B2_OUT="$(lease_acquire "$L2" "successor-B" 1500)"; B2_RC=$?
  B2_OWNER="$(lease_token "$L2")"
  : > "$R2.go"                       # let the delayed release resume
  wait "$SLOWREL"
  FINAL2="$(lease_token "$L2")"
  RETRY_OUT="$(lease_acquire "$L2" "successor-B" 1500)"; RETRY_RC=$?
  RETRY_OWNER="$(lease_token "$L2")"
  lease_release "$L2" "successor-B"
  if [ "$B2_RC" != 0 ] && [ "$B2_OWNER" != "successor-B" ] && [ -z "$FINAL2" ] && [ "$RETRY_RC" = 0 ] \
     && [ "$RETRY_OWNER" = "successor-B" ] && [ ! -e "$L2" ] && [ ! -e "$L2.guard" ]; then
    echo "  PASS  the delayed release removed only its own lease, and no rival held it meanwhile"
    echo "        (B rc=$B2_RC: ${B2_OUT:-none}, then rc=0 after the release finished)"
  else
    echo "  FAIL  B_RC=${B2_RC:-none} B_OWNER_AT_PAUSE=${B2_OWNER:-none} FINAL_OWNER=${FINAL2:-none} RETRY_RC=${RETRY_RC:-none} RETRY_OWNER=${RETRY_OWNER:-none} leftover=$([ -e "$L2" ] && echo yes || echo no)"
    FAIL=1
  fi
else
  echo "  FAIL  the barrier never fired — the scenario did not run"; FAIL=1
  kill "$SLOWREL" 2>/dev/null
fi

echo
if [ "$FAIL" -eq 0 ]; then echo "ALL PROPERTIES HOLD"; else echo "PROPERTIES VIOLATED"; fi
exit "$FAIL"
