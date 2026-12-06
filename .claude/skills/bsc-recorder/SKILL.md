---
name: bsc-recorder
description: Start or stop the fake BSC recorder for the current worktree's own Convex deployment, so a set built locally gets real BuySportsCards catalogue data (the fake replays what it has recorded; a miss is fetched from BSC by the recorder and saved). Use when asked to "start the BSC recorder", "record BSC for this set", "turn on the recorder", or when a local set build shows empty BSC results because the fake has no recording yet. Signs in as the test account only; never touches real seller data.
argument-hint: [start|stop|status]
allowed-tools: Bash
---

# bsc-recorder: the fake BSC recorder for this worktree

Every non-prod deployment talks to the fake BSC. A read the fake has never
seen is saved as a "miss" under the deployment's name. The recorder watches
one deployment's misses, replays each read against real BSC as the test
account, and stores the answer in the fake. Then the app's next request gets
real data.

The tool is the wrapper's `fake-bsc.sh` (`~/workspace/neonbinder/.claude/bin/`).
It builds itself from `origin/main` on first use after main moves, which takes
a minute or two.

## start (default)

1. Run from the worktree root. Read the deployment name from `apps/web/.env.local`:
   ```bash
   DEP=$(sed -nE 's/^CONVEX_DEPLOYMENT=dev:([a-z0-9-]+).*/\1/p' apps/web/.env.local | head -1)
   ```
   If it is empty, the worktree has no deployment yet. Run `agent-convex.sh --seed` first (see the root `CLAUDE.md`). Never point the recorder at shared dev or prod.
2. Preflight:
   - `~/.config/neonbinder/fake-bsc.env` must exist. If it is missing, ask the user to run `fake-bsc.sh set-password` with `!`, because the password is typed at a hidden prompt. Never read or print that file.
   - `~/workspace/neonbinder/.claude/bin/gcloud-auth-check` must print `OK`. If it prints `EXPIRED`, hand the user the `gcloud auth login` command from the root `CLAUDE.md`.
3. Check that this deployment's recorder isn't already running:
   `pgrep -fl "fake-bsc.sh record $DEP-"`. If it is, report it and stop.
4. Start the recorder with Bash `run_in_background: true`:
   ```bash
   ~/workspace/neonbinder/.claude/bin/fake-bsc.sh record "$DEP"- --yes
   ```
   Note the trailing dash: the prefix is the deployment name plus `-`.
5. Wait for `signed in to BSC; walking the miss list` in the output. Use a bounded `until grep …; do sleep 3; done`, and also stop on `error|fail`. Then tell the user:
   - It is recording.
   - Build or re-sync the set at `http://localhost:<3 + ticket number>/testing/sign-in?redirect=/admin/set-builder`.
   - A page that came back empty fills in once the recorder catches up, so retry it.

The recorder runs until it is stopped. Leave it running while the user tests.

## stop

Stop only this deployment's recorder. Other sessions run their own.

- If it was started in this session, stop its background task (TaskStop).
- Otherwise, signal its process group:
  ```bash
  PID=$(pgrep -f "fake-bsc.sh record $DEP-" | head -1)
  kill -TERM -- -$(ps -o pgid= -p "$PID" | tr -d ' ')
  ```
  The token-refresh watchdog and temp files clean themselves up.
- **Never** `pkill -f "fake-bsc.sh record"`. That kills every session's recorder.

## status

Run `pgrep -fl "fake-bsc.sh record $DEP-"`, then show the last few lines of its output if it was started in this session.

## Rules

- Recordings go only to the fake's bucket, never into a repo. Agents may run `record` without review.
- This skill covers catalogue reads only. A real BSC seller write (`capture` / `undo`) is a separate, deliberate step. See the GUIDE and the PR's plan.
