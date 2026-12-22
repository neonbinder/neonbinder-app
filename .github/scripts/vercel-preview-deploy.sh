#!/usr/bin/env bash
# Run `vercel deploy` for a PR preview, with one retry when Convex's API
# answered 500 (NEO-728).
#
# The hosted build runs `npx convex deploy`. The Convex CLI does not retry an
# HTTP 500 on the two POSTs below (claim: network errors only; push: network
# errors and 404), so one bad answer fails the build and ejects the PR from the
# merge queue. `vercel deploy` prints only "Command ... exited with 1", so the
# cause is read from the hosted build log with `vercel inspect <url> --logs`.
#
# Retried: a 500 InternalServerError on claim_preview_deployment or
# deploy2/start_push. Everything else, and a log that cannot be read, fails
# after one deploy. At most two deploys. The second claim reuses the preview of
# the same branch name (the CLI's default), so it makes no extra Convex preview.
#
# Usage: vercel-preview-deploy.sh <vercel deploy arguments...>
# Env: VERCEL_TOKEN, VERCEL_ORG_ID (read the build log);
#      PREVIEW_RETRY_DELAY (seconds, default 30).
# Stdout: only the successful deploy's stdout (the URL). Everything else goes
# to stderr. The build log is never printed: it names the Convex deployment and
# this repo's logs are public.
# Exit: 0, or the last deploy's exit code.
set -uo pipefail

delay="${PREVIEW_RETRY_DELAY:-30}"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Stdout to a file, stderr live in the job log and kept for the deployment URL.
deploy() {
  vercel deploy "$@" 2>&1 >"$work/out" | tee "$work/err" >&2
  return "${PIPESTATUS[0]}"
}

# Prints the Convex endpoint that answered 500; fails if the log shows none.
convex_500() {
  local url log="$work/build.log" prefix
  url=$(sed -nE 's#^Preview: (https://[a-z0-9-]+\.vercel\.app)( .*)?$#\1#p' "$work/err" | head -n 1)
  [ -n "$url" ] || return 1

  local bound=()
  command -v timeout >/dev/null 2>&1 && bound=(timeout -k 10 120)
  # inspect exits 1 for a failed deployment, so only the content counts. It
  # writes the log to stderr.
  ${bound[@]+"${bound[@]}"} vercel inspect "$url" --logs \
    --token="${VERCEL_TOKEN:-}" --scope="${VERCEL_ORG_ID:-}" \
    </dev/null >"$log" 2>&1 || true

  # A build log line: timestamp, the CLI's cross mark, then the error.
  prefix='^[0-9T:.Z-]+ +(✖ )?Error fetching POST +https://'
  local answer=' 500 Internal Server Error: InternalServerError:'
  if grep -qE "${prefix}api\.convex\.dev/api/claim_preview_deployment${answer}" "$log"; then
    echo claim_preview_deployment
  elif grep -qE "${prefix}[a-z0-9.-]+\.convex\.cloud/api/deploy2/start_push${answer}" "$log"; then
    echo deploy2/start_push
  else
    return 1
  fi
}

rc=0
deploy "$@" || rc=$?
if [ "$rc" -ne 0 ]; then
  if ! endpoint=$(convex_500); then
    echo "Not retrying: the build log shows no Convex 500, or could not be read." >&2
    exit "$rc"
  fi
  echo "::warning::Convex answered 500 on $endpoint; deploying the preview once more in ${delay}s" >&2
  sleep "$delay"
  rc=0
  deploy "$@" || rc=$?
  [ "$rc" -eq 0 ] || exit "$rc"
fi
cat "$work/out"
