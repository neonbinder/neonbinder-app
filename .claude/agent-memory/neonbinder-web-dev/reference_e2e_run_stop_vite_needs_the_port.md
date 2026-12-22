---
name: e2e-run-stop-vite-needs-the-port
description: `e2e-run.mjs stop-vite` with no --port stops whatever this worktree's Vite listens on the default 3<ticket> port, even one you did not start
metadata:
  type: reference
---

`node playwright/tools/e2e-run.mjs stop-vite` targets the default port
(3 + ticket number). Its only check is that the listener's cwd is this
worktree's `apps/web`, so an older Vite someone else left there is stopped.

**How to apply:** if you ran with `--port N` (because the default port was
already taken), stop with `stop-vite --port N`. Check `lsof` on the default
port before the first run so you know whose it is.
