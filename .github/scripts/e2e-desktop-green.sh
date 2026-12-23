#!/usr/bin/env bash
# NEO-935: seed-mobile's "is the desktop pass green?" (its `desktop_green`
# output, which gates the reset, the whole mobile pass and the gate's verdict).
# Green means every desktop shard concluded `success`, or some did not and the
# desktop rescue job did. Anything else, including an empty or missing value, is
# red (fail closed, fail fast as before).
#
# Environment: R_SHARDS_GREEN (the shard wait's all_success), R_RESCUE_GREEN
# (the rescue wait's all_success; empty when the shards were green and it did
# not wait). Output (stdout, append to $GITHUB_OUTPUT): green=true|false.
set -uo pipefail

green=false
if [ "${R_SHARDS_GREEN:-}" = "true" ]; then
  green=true
elif [ "${R_SHARDS_GREEN:-}" = "false" ] && [ "${R_RESCUE_GREEN:-}" = "true" ]; then
  green=true
  echo "Desktop shards were red and the desktop rescue passed on a fresh seed (NEO-935)." >&2
fi
echo "green=$green"
