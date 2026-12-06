---
name: bsc-recorder
description: Start or stop the fake BSC recorder for the current ticket worktree's own Convex deployment, so a set built locally gets real BuySportsCards catalogue data (the fake replays what it has recorded; a miss is fetched from BSC by the recorder and saved). Use when asked to "start the BSC recorder", "record BSC for this set", "turn on the recorder", or when a local set build shows empty BSC results because the fake has no recording yet. Signs in as the test account only; catalogue reads only, never a seller write.
argument-hint: [start|stop|status]
allowed-tools: Bash
---

# bsc-recorder: the fake BSC recorder for this worktree

Every non-prod deployment talks to the fake BSC. A read the fake has never
seen is saved as a "miss" under the deployment's name. The recorder watches
one deployment's misses, replays each read against real BSC as the test
account, and stores the answer in the fake. The app's next request then gets
real data.

The tool is the wrapper's `fake-bsc.sh` (`~/workspace/neonbinder/.claude/bin/`).
It builds itself from `origin/main` on first use after main moves, which takes
a minute or two.

## Every command starts by reading the deployment

Each Bash call starts a fresh shell, so `start`, `stop` and `status` all begin
with this block in the same call, and stop if it refuses:

```bash
ROOT=$(git rev-parse --show-toplevel)
case "$ROOT" in */worktrees/neo-[0-9]*) ;; *) echo "not a ticket worktree ($ROOT); refusing" >&2; exit 1;; esac
DEP=$(sed -nE 's/^CONVEX_DEPLOYMENT=dev:([a-z0-9-]+).*/\1/p' "$ROOT/apps/web/.env.local" | head -1)
[ -n "$DEP" ] || { echo "no worktree deployment in apps/web/.env.local; refusing" >&2; exit 1; }
MAIN_DEP=$(sed -nE 's/^CONVEX_DEPLOYMENT=dev:([a-z0-9-]+).*/\1/p' ~/workspace/neonbinder/main/apps/web/.env.local 2>/dev/null | head -1)
[ "$DEP" != "$MAIN_DEP" ] || { echo "this worktree still points at the main checkout's deployment; run agent-convex.sh --seed first" >&2; exit 1; }
```

Always write `$DEP` in commands, never the expanded name. Otherwise `pgrep -f`
can match the calling shell itself.

Only run this from a ticket worktree. `main/`, the wrapper root and cloud
threads point at shared dev, and that deployment's recorder is started by hand,
never by this skill. If the worktree has no deployment yet, run
`agent-convex.sh --seed` first (see the root `CLAUDE.md`).

## start (default)

1. Preflight:
   - The recorder's saved credentials file must exist; the wrapper's `fake-bsc.sh` header names it. If it is missing, ask the user to run `fake-bsc.sh set-password` **in a separate terminal window**, not with `!`. The password is typed at a hidden prompt and must never enter this conversation.
   - Never read, `cat`, `source` or print that file, and never pass the password as an argument.
   - `~/workspace/neonbinder/.claude/bin/gcloud-auth-check` must print `OK`. If it prints `EXPIRED`, hand the user the `gcloud auth login` command from the root `CLAUDE.md`.
2. If `pgrep -f "fake-bsc.sh record $DEP-" | grep -vx "$$"` finds a process, this deployment's recorder is already running. Report that and stop.
3. Start the recorder with Bash `run_in_background: true`:
   ```bash
   ~/workspace/neonbinder/.claude/bin/fake-bsc.sh record "$DEP"- --yes
   ```
   - `--yes` means "use the saved password, no terminal", which a background run needs.
   - The prefix is the deployment name plus a trailing `-`.
4. Wait with a bounded loop that prints only the matched words, never a raw output line:
   ```bash
   for i in $(seq 1 60); do grep -m1 -oE 'signed in to BSC; walking the miss list|error|fail' "$OUT" && break; sleep 3; done
   ```
   (`$OUT` is the background task's output file.)
   - Never `tail`, `cat` or read that file. An HTTP error line can carry a session token.
   - On `error` or `fail`, tell the user the recorder failed and give them the output file's path, so they can read it in their own terminal.
   - Never copy recorder output into memory, a commit, a PR, Linear or a thread.
5. Tell the user:
   - It is recording.
   - Build or re-sync the set at `http://localhost:3<ticket number>/testing/sign-in?redirect=/admin/set-builder` (NEO-742 → port 3742).
   - A page that came back empty fills in once the recorder catches up, so retry it.

The recorder runs until it is stopped. Leave it running while the user tests.

## stop

Stop only this deployment's recorder. Other sessions run their own.

- If it was started in this session, stop its background task (TaskStop).
- Otherwise, after the deployment block, run:
  ```bash
  PID=$(pgrep -f "fake-bsc.sh record $DEP-" | grep -vx "$$" | head -1)
  [ -n "$PID" ] || { echo "no recorder running for $DEP"; exit 0; }
  PG=$(ps -o pgid= -p "$PID" | tr -d ' ')
  if [ -n "$PG" ] && [ "$PG" -gt 1 ] && ps -o command= -p "$PG" | grep -q "fake-bsc.sh record $DEP-"; then
    kill -TERM -- "-$PG"   # the recorder leads its own group: watchdog and temp files clean up with it
  else
    kill -TERM "$PID"      # shared group: signal the recorder alone
  fi
  ```
- **Never** `pkill -f "fake-bsc.sh record"`. That kills every session's recorder.
- Never `kill` with an empty PID or group. In zsh, `kill -- -` signals the caller's own group.

## status

After the deployment block, run `pgrep -f "fake-bsc.sh record $DEP-" | grep -vx "$$"`. If the recorder was started in this session, say whether the signed-in line has appeared, checked with the same `grep -m1 -oE`. Never show a raw output line.

## Rules

- Recordings go only to the fake's bucket, never into a repo. Agents may run `record` without review.
- A real BSC seller write (`capture` / `undo`) is a separate, deliberate step that needs the user's go-ahead. This skill never runs one.
