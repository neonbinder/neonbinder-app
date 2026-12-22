#!/usr/bin/env bash
# NEO-935: the `e2e` gate's "Shard jobs" decision, pulled out of e2e.yml so it
# can be tested. It passes only when the upstream verdict was `ok` and each pass
# either concluded `success`, or concluded `failure` and its rescue job
# succeeded. `cancelled`, `skipped` and anything unknown are red, whatever the
# rescue says.
#
# Usage:
#   e2e-shard-jobs-verdict.sh            judge; exit 1 when red
#   e2e-shard-jobs-verdict.sh publish    judge, then print `rescued=true|false`
#                                        (stdout, for $GITHUB_OUTPUT). `true`
#                                        only when a pass failed and the gate's
#                                        own confirm step wrote RESCUED_LIST.
#
# Environment: UPSTREAM_VERDICT, UPSTREAM_FAILED, FAIL_FAST (from the "Upstream
# jobs" step), R_SHARD_DESKTOP, R_SHARD_MOBILE, R_RESCUE_DESKTOP,
# R_RESCUE_MOBILE (needs.<job>.result), and for publish RESCUED_LIST.
set -uo pipefail

mode="${1:-judge}"
R_SHARD_DESKTOP="${R_SHARD_DESKTOP:-}"
R_SHARD_MOBILE="${R_SHARD_MOBILE:-}"
R_RESCUE_DESKTOP="${R_RESCUE_DESKTOP:-}"
R_RESCUE_MOBILE="${R_RESCUE_MOBILE:-}"

# Messages go to stderr: publish's stdout is the step output.
fail() {
  echo "::error::$1" >&2
  exit 1
}

if [ "${UPSTREAM_FAILED:-0}" = "1" ]; then
  fail "Upstream verdict: setup or a seed did not succeed (see the Upstream jobs step)"
fi
if [ "${FAIL_FAST:-0}" = "1" ]; then
  # NEO-627: the mobile jobs were skipped on purpose; only desktop counts.
  fail "Fail fast: the desktop pass was red (shard-desktop=$R_SHARD_DESKTOP rescue-desktop=$R_RESCUE_DESKTOP), so the mobile pass was skipped."
fi
[ "${UPSTREAM_VERDICT:-}" = "ok" ] || fail "no upstream verdict: the Upstream jobs step did not report ok"

# pass_ok <shard result> <rescue result>
pass_ok() {
  case "$1" in
    success) return 0 ;;
    failure) [ "$2" = "success" ] ;;
    *) return 1 ;;
  esac
}

if ! pass_ok "$R_SHARD_DESKTOP" "$R_RESCUE_DESKTOP" || ! pass_ok "$R_SHARD_MOBILE" "$R_RESCUE_MOBILE"; then
  fail "a shard job did not succeed and was not rescued (desktop=$R_SHARD_DESKTOP rescue=$R_RESCUE_DESKTOP, mobile=$R_SHARD_MOBILE rescue=$R_RESCUE_MOBILE)"
fi

case "$mode" in
  judge) ;;
  publish)
    rescued=false
    if [ "$R_SHARD_DESKTOP" = "failure" ] || [ "$R_SHARD_MOBILE" = "failure" ]; then
      [ -s "${RESCUED_LIST:-}" ] || fail "a pass failed and was rescued, but the gate wrote no rescued list"
      rescued=true
    fi
    echo "rescued=$rescued"
    ;;
  *) fail "unknown mode" ;;
esac
