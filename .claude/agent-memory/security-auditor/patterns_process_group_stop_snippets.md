---
name: process-group-stop-snippets
description: Auditing a skill/doc "stop" snippet that kills by pgrep + process group: empty-PID kill(0), ancestor exclusion, shell state between calls
metadata:
  type: feedback
---

Rule: a stop snippet of the form `kill -TERM -- -$(ps -o pgid= -p "$PID" | tr -d ' ')` needs an empty/<=1 guard and a leader check.

**Why:** measured on macOS zsh (NEO-744 bsc-recorder skill): with PID empty, `ps` prints nothing and zsh's `kill -TERM -- -` is accepted (zsh isanum("-") is true, atoi gives 0) and signals the caller's own process group (exit by SIGTERM). Bash refuses `-`, zsh does not. Also: BSD/macOS `pgrep -f` excludes its own ancestors by default (`-a` includes them), so the calling tool shell never self-matches; but another shell whose argv carries the literal pattern can. The Claude Code Bash tool shell is its own pgid leader (pgid != claude's), so a group kill from a tool-launched process does not reach the claude process; a process started from a script without job control shares the script's group.

**How to apply:** flag any snippet that (a) uses `$VAR` derived in an earlier Bash call (shell state does not persist, so the var is empty and the pattern degrades), (b) group-kills without `[ -n "$PG" ] && [ "$PG" -gt 1 ]`, or (c) group-kills without confirming the group leader is the intended process. Suggest re-deriving the var in the same call and refusing on empty. See [[live-account-probe-and-capture]].
