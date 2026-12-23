---
name: browser-runner-to-server-executor
description: Moving a browser-driven queue runner (Set Up build/fetch) onto a server executor acting as a stored admin — what goes internal, what goes over loopback, what the browser's wake-ups become, bundling traps, monotonic run counters, MCP rows inherit button gates
metadata:
  type: project
---

Planned for NEO-940 (2026-12-22), after a security review and spikes:

- Split the runner. Bookkeeping (claim, renew, report/settle, pump) becomes internal mutations sharing helpers factored out of the public ones; only the build work goes over a loopback client authenticated as the actor. If the worker reports over the actor's session, an actor who lost admin can't settle and the job loops forever.
- The actor comes off the run row (never an arg); only named public mutations write it from `requireAdmin`. Rows created before the change have no actor: plan a read-only fallback (e.g. `startedByUserId`) or they strand at deploy.
- Clerk convex JWTs live 1 h and revoke doesn't kill minted ones: check the role with Clerk before each job and mint per job; one session per run, reused after an owner check, swept by cron (sessions live 7 days).
- The browser's wake-ups (subscription fires, runner starts on mount) have no server twin. Replace them with a bounded delayed re-check plus a public `kick` the screen and the agent tools call; never an unbounded poll (cost).
- Anything convex/ imports must use relative paths (no `@/` alias in the convex tsconfig) and must not import a `.tsx`, type-only included: move shared types to `convex/lib` first, and give each moved range one owning PR.

- Per-mount counters become run-wide fields: keep them monotonic. A reset on some later door (NEO-940 parity audit: the fetch ask counters reset on a Build it re-arm) reuses ask numbers the screen compares against and can leave a live server driver reading "lists running" with no new ask, idling until its lap ends.
- An MCP row that presses a button must carry the gate the screen puts on that button, even when the gate is a component condition (NEO-940: Build it on a finished, still-eligible set is "Link remaining cards" first, `BuildStep` relink; `set_build` called `go` straight). Diff each write row against the button's `onNext`/`onClick` branch, not only against the mutation it calls.

**Why:** the runner's rules sat in hooks and components; the naive plan ("call the same functions from an action") misses the settle trap, the wake-up gap and legacy rows.
**How to apply:** any plan moving a client-driven loop server-side. Related: [[set-up-stage-rules-live-in-components]], [[scheduled-marketplace-work-has-no-caller-identity]].
