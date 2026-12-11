#!/bin/sh
# Build-lane lease: a claim with a heartbeat, because age is not liveness.
#
# The rule this replaces was a pure age test ("younger than 35 minutes"). A live holder
# overran it -- 48 minutes into one turn, landing commits and running reviews the whole time --
# so a successor reading the rule literally would have overwritten a live claim and put two
# builds on one tree. The holder therefore refreshes the claim as it works, and liveness is
# read from the claim's **mtime**: a dead holder stops touching it, and only then does it age
# out. The epoch *value* inside the file is the claim time, for the log row -- never the
# liveness test.
#
# Usage:
#   ops/build_lease.sh claim     claim if free, or take over a stale claim (rc 12 if live)
#   ops/build_lease.sh refresh   heartbeat: touch the claim this session holds
#   ops/build_lease.sh check     print LIVE / STALE / FREE
#   ops/build_lease.sh release   remove the claim
#
# Exit codes: 0 live/ok · 1 stale · 2 free · 3 nothing to refresh · 12 refused, live claim
# · 64 usage. Window: BUILD_LEASE_WINDOW_SECS (default 2100 = 35 min). Path: BUILD_LEASE
# (default ops/.build.lock), overridable so the test never touches the live claim.
set -eu

LOCK="${BUILD_LEASE:-ops/.build.lock}"
WINDOW="${BUILD_LEASE_WINDOW_SECS:-2100}"

now() { date -u +%s; }

mtime() {
  # BSD/macOS stat first, then GNU. The file's mtime is the heartbeat.
  stat -f %m "$LOCK" 2>/dev/null || stat -c %Y "$LOCK" 2>/dev/null
}

age() {
  echo $(( $(now) - $(mtime) ))
}

case "${1:-}" in
  check)
    if [ ! -e "$LOCK" ]; then
      echo "FREE"
      exit 2
    fi
    a="$(age)"
    if [ "$a" -lt "$WINDOW" ]; then
      echo "LIVE age=${a}s window=${WINDOW}s claimed=$(cat "$LOCK")"
      exit 0
    fi
    echo "STALE age=${a}s window=${WINDOW}s claimed=$(cat "$LOCK")"
    exit 1
    ;;
  claim)
    if [ -e "$LOCK" ]; then
      a="$(age)"
      if [ "$a" -lt "$WINDOW" ]; then
        echo "REFUSED a live claim exists (age=${a}s, window=${WINDOW}s, claimed=$(cat "$LOCK"))"
        exit 12
      fi
      echo "TAKEOVER the previous claim went stale (age=${a}s, claimed=$(cat "$LOCK"))"
    fi
    printf '%s\n' "$(now)" > "$LOCK"
    echo "CLAIMED $(cat "$LOCK")"
    ;;
  refresh)
    if [ ! -e "$LOCK" ]; then
      echo "NOTHING TO REFRESH: no claim on disk"
      exit 3
    fi
    touch "$LOCK"
    echo "REFRESHED claimed=$(cat "$LOCK")"
    ;;
  release)
    rm -f "$LOCK"
    echo "RELEASED"
    ;;
  *)
    echo "usage: $0 claim|refresh|check|release" >&2
    exit 64
    ;;
esac
