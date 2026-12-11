#!/usr/bin/env bash
# Token-file mutex with an atomic claim. Sourced by ops/audit.sh.
#
# The lease is a *file* holding "<epoch> <token>", and it is claimed with `ln` -- an atomic
# test-and-set that fails if the name is taken and that brings the whole lease, owner token
# included, into the namespace in that one syscall. There is therefore no window in which a
# lease exists without an owner. That window is where every F-004 interleaving came from:
# the earlier form made a directory with `mkdir` and then wrote `owner` inside it, so a
# contender could take over (or move aside) a lease that had no owner yet, and the holder
# could be left believing it owned a directory someone else was holding. A legacy directory
# lease is still read and taken over, so a crashed run on the old code cannot wedge the lane.
#
# The two interleavings the auditor reproduced, and what closes them:
#   1. a contender that judged a lease stale and then acted on the *path* could move a
#      successor's live lease aside and delete it. Fixed: the eviction is one atomic rename
#      of the lease itself, and what that rename produced is compared against the lease that
#      was judged. A lease that is not the one we judged goes back untouched (`mv -n`, which
#      cannot clobber) and the contender loses with exit 12.
#   2. a slow owner's release could delete a successor's fresh lease, because it checked the
#      token and then removed the path. Fixed: release renames the lease aside under its own
#      token first, re-checks that what it is holding is still its own, and only then deletes
#      -- and it only ever deletes what it renamed.
# Reads use the shell builtin `read`, not `awk`: the gap between "judge this lease" and "act
# on it" has to be as short as it can be, and one fork per read is milliseconds on this box.
#
# Every case of that shape is closed the same way, and the mechanism is *not* another
# identity re-check: all mutations (eviction and release) are serialized behind a **guard**
# -- one more file claimed with one atomic `ln`, holding "<epoch> <pid> <token>" -- and the
# judgment is re-made *inside* the guard. A guard whose recorded pid is still alive cannot
# be stolen (`kill -0`), so a contender paused between its check and its act holds the guard
# and no rival can act on the same lease meanwhile: it loses with `SKIP reason=guard_in_flight`
# instead. Only a crashed owner (dead pid) or an hour-old guard is reclaimable, and the
# reclaim is itself one atomic `mv` whose result is compared against the guard that was
# judged. A contender that has to wait is therefore refused rather than raced; there is no
# interleaving in which two contenders both return success, which is what F-004 asked for.
#
# What remains, stated rather than hidden:
#   - release retries the guard for ~0.5s and then gives up *without* deleting anything
#     (`LEASE_RELEASE_SKIP reason=guard_in_flight`), so a lease can outlive a tick that was
#     refused the guard; the next tick takes it over as stale rather than the lane racing.
#   - stealing a guard whose owner is dead has a narrow window of its own (the `mv` aside
#     frees the name); it never deletes a guard it did not just move, and a live owner can
#     never reach that path, so the harm it could do is bounded to a guard left by a crash.
#   - nothing else reads a lease's contents, so a `*.claim.<token>` or `*.guard.*` file left
#     by a killed tick is inert.
#
# Contract:  lease_acquire <lockpath> <token> <stale_after_s>
#              0  + prints "TAKEOVER ..."  -> acquired, took over a stale lease
#              0  + prints nothing         -> acquired, the lease was free
#              12 + prints "SKIP ..."      -> someone else holds it
#           lease_release <lockpath> <token>   (no-op unless this token owns it)

# Read a lease into LOCK_EPOCH / LOCK_TOKEN without forking. A legacy *directory* lease
# keeps the same line in <dir>/owner.
lease__read() {
  LOCK_EPOCH=""; LOCK_TOKEN=""
  if [ -d "$1" ]; then
    [ -r "$1/owner" ] && IFS=' ' read -r LOCK_EPOCH LOCK_TOKEN < "$1/owner"
  else
    [ -r "$1" ] && IFS=' ' read -r LOCK_EPOCH LOCK_TOKEN < "$1"
  fi
  return 0
}

lease_age() {
  local started
  lease__read "$1"; started="$LOCK_EPOCH"
  # No readable epoch is NOT evidence of staleness: the holder may be mid-claim, or a
  # crashed tick may have left something unreadable behind. Refuse to call it stale.
  case "$started" in ''|*[!0-9]*) echo fresh; return;; esac
  echo $(( $(date -u +%s) - started ))
}

# A private, fully-populated claim file: one writer, and nobody reads the name until it is
# a lease.
lease__prepare() { printf '%s %s\n' "$(date -u +%s)" "$2" > "$1" 2>/dev/null; }

# Claim a free name: one atomic `ln` of a prepared claim file. 0 = this token owns it.
lease__claim() {
  local pending="$1.claim.$2"
  rm -f "$pending"
  lease__prepare "$pending" "$2" || return 1
  if [ ! -d "$1" ] && ln "$pending" "$1" 2>/dev/null; then rm -f "$pending"; return 0; fi
  rm -f "$pending"
  return 1
}

# Put back a lease we renamed aside in error. `-n` never clobbers, so this cannot destroy a
# successor that claimed the name in the meantime; if it cannot be restored we say so loudly
# and leave it on disk rather than deleting it.
lease__hand_back() {
  local from="$1" to="$2" i=0
  while [ "$i" -lt 25 ]; do
    if mv -n "$from" "$to" 2>/dev/null && [ ! -e "$from" ]; then return 0; fi
    i=$((i + 1))
    sleep 0.02
  done
  echo "LEASE_ORPHAN path=$from reason=hand_back_failed" >&2
  return 1
}

lease_acquire() {
  local lock="$1" token="$2" stale_after="$3" age snap dead

  # 1. Free name? One atomic `ln`, and the lease arrives carrying its owner.
  if lease__claim "$lock" "$token"; then return 0; fi

  # 2. Somebody holds it. Is it stale?
  lease__read "$lock"
  age="$(lease_age "$lock")"
  if [ "$age" = fresh ] || [ "$age" -lt "$stale_after" ]; then
    echo "SKIP reason=in_flight age=${age}"
    return 12
  fi
  if [ -z "$LOCK_EPOCH" ]; then
    # Old enough, but by a reading we cannot verify. Leave it alone rather than guess.
    echo "SKIP reason=unreadable_lease age=${age}s"
    return 12
  fi

  # 3. Take the mutation guard. Everything from here to the claim is one critical section:
  #    a contender that judged this lease stale while we were judging it cannot act on that
  #    judgment, it is refused here.
  if ! lease__guard_claim "$lock" "$token"; then
    echo "SKIP reason=guard_in_flight age=${age}s"
    return 12
  fi

  # 4. Re-judge *inside* the guard: the first judgment may be old enough to be a successor's
  #    fresh lease by now, and acting on it is what the auditor reproduced twice.
  if [ -e "$lock" ]; then
    lease__read "$lock"
    age="$(lease_age "$lock")"
    if [ "$age" = fresh ] || [ "$age" -lt "$stale_after" ]; then
      lease__guard_release "$lock" "$token"
      echo "SKIP reason=in_flight age=${age}s"
      return 12
    fi
    if [ -z "$LOCK_EPOCH" ]; then
      lease__guard_release "$lock" "$token"
      echo "SKIP reason=unreadable_lease age=${age}s"
      return 12
    fi
    snap="$LOCK_EPOCH $LOCK_TOKEN"

    # 5. Evict *the lease we just judged*, with one atomic rename, then confirm that is what
    #    we got. Nothing else can mutate the lease while we hold the guard, so a mismatch
    #    means a plain claimer took a free name of ours; it goes back untouched and we lose.
    dead="$lock.dead.$token"
    if mv "$lock" "$dead" 2>/dev/null; then
      lease__read "$dead"
      if [ "$LOCK_EPOCH $LOCK_TOKEN" != "$snap" ]; then
        lease__hand_back "$dead" "$lock" || true
        lease__guard_release "$lock" "$token"
        echo "SKIP reason=lease_replaced age=${age}s"
        return 12
      fi
      rm -rf "$dead"
    fi
  fi

  # 6. The name is free now: one atomic claim, and exactly one contender can win it. A
  #    contender that slipped in while the name was free gets it; we lose cleanly.
  if lease__claim "$lock" "$token"; then
    lease__guard_release "$lock" "$token"
    echo "TAKEOVER reason=stale_lease age=${age}s"
    return 0
  fi
  lease__guard_release "$lock" "$token"
  echo "SKIP reason=lost_takeover_race age=${age}s"
  return 12
}

# --- the mutation guard -----------------------------------------------------------------
# One file, claimed with one atomic `ln`, deleted only by the token that claimed it. It
# guards *mutations* of a lease (eviction, release) so that every check-then-act pair runs
# with no rival mutator in the middle. Reads never take it.
lease__guard_read() {
  GUARD_EPOCH=""; GUARD_PID=""; GUARD_TOKEN=""
  [ -r "$1" ] && IFS=' ' read -r GUARD_EPOCH GUARD_PID GUARD_TOKEN < "$1"
  return 0
}

# 0 = this token holds the guard; 1 = somebody else does, or a dead one could not be
# reclaimed. Deliberately never blocks: a refused contender is reported, not queued.
lease__guard_claim() {
  local lock="$1" token="$2" guard="$1.guard" pending snap dead now age
  now="$(date -u +%s)"
  pending="$guard.claim.$token"
  rm -f "$pending"
  printf '%s %s %s\n' "$now" "$$" "$token" > "$pending" 2>/dev/null || return 1
  if ln "$pending" "$guard" 2>/dev/null; then rm -f "$pending"; return 0; fi

  # Occupied. Only a *dead* owner -- or a guard no live process could still be inside --
  # may be displaced, and then only by the contender that wins the following `ln`.
  lease__guard_read "$guard"
  snap="$GUARD_EPOCH $GUARD_PID $GUARD_TOKEN"
  age=$(( now - ${GUARD_EPOCH:-0} ))
  if [ -n "$GUARD_PID" ]; then
    kill -0 "$GUARD_PID" 2>/dev/null && [ "$age" -lt 3600 ] && { rm -f "$pending"; return 1; }
  elif [ "$age" -lt 3600 ]; then
    # No pid to check (an old-format guard, or a half-written one): refuse rather than guess.
    rm -f "$pending"; return 1
  fi
  dead="$guard.dead.$token"
  if mv "$guard" "$dead" 2>/dev/null; then
    lease__guard_read "$dead"
    if [ "$GUARD_EPOCH $GUARD_PID $GUARD_TOKEN" = "$snap" ] && ln "$pending" "$guard" 2>/dev/null; then
      rm -f "$dead" "$pending"
      return 0
    fi
    # We moved a guard we did not judge, or lost the reclaim race: put it back if the name
    # is free, and never delete what we did not just take possession of.
    mv -n "$dead" "$guard" 2>/dev/null || echo "LEASE_ORPHAN path=$dead reason=guard_hand_back_failed" >&2
  fi
  rm -f "$pending"
  return 1
}

lease__guard_release() {  # takes the *lock* path, like lease__guard_claim
  local guard="$1.guard" token="$2" mine
  lease__guard_read "$guard"
  [ "$GUARD_TOKEN" = "$token" ] || return 0
  mine="$guard.released.$token"
  mv "$guard" "$mine" 2>/dev/null || return 0
  lease__guard_read "$mine"
  if [ "$GUARD_TOKEN" = "$token" ]; then
    rm -f "$mine"
  else
    mv -n "$mine" "$guard" 2>/dev/null || true
  fi
  return 0
}

lease_release() {
  local lock="$1" token="$2" mine i=0
  lease__read "$lock"
  [ "$LOCK_TOKEN" = "$token" ] || return 0
  # Releasing is a mutation too: take the guard, and re-confirm ownership inside it. A
  # refused release deletes nothing at all -- the lease is left for the next stale takeover.
  while ! lease__guard_claim "$lock" "$token"; do
    i=$((i + 1))
    if [ "$i" -ge 25 ]; then
      echo "LEASE_RELEASE_SKIP reason=guard_in_flight" >&2
      return 0
    fi
    sleep 0.02
  done
  lease__read "$lock"
  if [ "$LOCK_TOKEN" != "$token" ]; then
    lease__guard_release "$lock" "$token"
    return 0
  fi
  # The check above is evidence, not a guarantee: claim the lease with one atomic rename and
  # confirm what we claimed is ours before destroying anything.
  mine="$lock.released.$token"
  if mv "$lock" "$mine" 2>/dev/null; then
    lease__read "$mine"
    if [ "$LOCK_TOKEN" = "$token" ]; then
      rm -rf "$mine"
    else
      lease__hand_back "$mine" "$lock" || true
    fi
  fi
  lease__guard_release "$lock" "$token"
  return 0
}
