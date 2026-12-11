#!/bin/sh
# Properties of the build lease, forced rather than asserted.
#
# Every property here is one the lane's contract depends on; the last one is the falsification
# a build tick wrote into its own log line ("the liveness test is purely an age test, and this
# tick falsifies it -- a live holder was 48 minutes into its turn"). Run it with:
#
#   sh ops/build_lease_test.sh
#
# It uses its own claim path, so the live claim is never touched.
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"
export BUILD_LEASE="$TMP/claim"
export BUILD_LEASE_WINDOW_SECS=100
PASS=0
FAIL=0

# A function, not a variable: this repository's path contains a space, and `sh $LEASE` would
# word-split it into a command that does not exist.
lease() { sh "$HERE/build_lease.sh" "$@"; }

ok() { PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"; }
bad() { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }

expect() { # expect <label> <want-rc> <command...>
  label="$1"; want="$2"; shift 2
  set +e
  out="$("$@" 2>&1)"
  rc=$?
  set -e
  if [ "$rc" = "$want" ]; then ok "$label (rc=$rc)"; else bad "$label: want rc=$want, got rc=$rc — $out"; fi
}

backdate() { # make the claim look older than the window, by mtime and by epoch
  old=$(( $(date -u +%s) - 5000 ))
  printf '%s\n' "$old" > "$BUILD_LEASE"
  # `touch -t` reads its stamp as LOCAL time, so build it without -u: a UTC stamp is offset by
  # the timezone and lands in the future (observed here as `age=-9400s`, which is how this
  # property failed the first time it ran).
  if touch -t "$(date -v-5000S '+%Y%m%d%H%M.%S' 2>/dev/null)" "$BUILD_LEASE" 2>/dev/null; then
    :
  else
    touch -t "$(date -d '-5000 seconds' '+%Y%m%d%H%M.%S')" "$BUILD_LEASE"
  fi
}

echo "build lease: window=${BUILD_LEASE_WINDOW_SECS}s claim=$BUILD_LEASE"

# 1. free -> claim -> live
expect "check on a free claim is FREE (rc 2)" 2 lease check
expect "claim on a free claim succeeds" 0 lease claim
expect "check then reads LIVE (rc 0)" 0 lease check

# 2. a live claim is refused, and is not overwritten
before="$(cat "$BUILD_LEASE")"
expect "a second claim is refused (rc 12)" 12 lease claim
after="$(cat "$BUILD_LEASE")"
if [ "$before" = "$after" ]; then ok "the refused claim was left byte-identical"; else bad "the refused claim was overwritten: $before -> $after"; fi

# 3. the heartbeat: refreshing an aged claim returns it to live
backdate
expect "an aged claim reads STALE (rc 1)" 1 lease check
expect "refresh returns 0" 0 lease refresh
expect "a refreshed claim reads LIVE again (rc 0)" 0 lease check

# 4. THE FALSIFIER: an old epoch with a fresh mtime is a LIVE holder, not an abandoned one.
#    An age-only rule would have overwritten exactly this holder.
old=$(( $(date -u +%s) - 5000 ))
printf '%s\n' "$old" > "$BUILD_LEASE"
expect "a live holder whose epoch is old still reads LIVE (rc 0)" 0 lease check
expect "and a successor's claim is still refused (rc 12)" 12 lease claim

# 5. a genuinely dead holder: nothing refreshes it, so it ages out and may be taken over
backdate
expect "an unrefreshed claim reads STALE (rc 1)" 1 lease check
set +e
takeover="$(lease claim 2>&1)"; trc=$?
set -e
if [ "$trc" = 0 ] && printf '%s' "$takeover" | grep -q TAKEOVER; then
  ok "a stale claim is taken over, and says so"
else
  bad "a stale claim was not taken over as documented: rc=$trc — $takeover"
fi

# 6. nothing to refresh, release frees it, unknown verbs are refused
expect "release returns 0" 0 lease release
expect "refresh with no claim on disk is rc 3" 3 lease refresh
expect "check after release is FREE (rc 2)" 2 lease check
expect "claim after release succeeds" 0 lease claim
expect "usage on an unknown verb is rc 64" 64 lease nonsense

rm -rf "$TMP"
printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" = 0 ] || exit 1
