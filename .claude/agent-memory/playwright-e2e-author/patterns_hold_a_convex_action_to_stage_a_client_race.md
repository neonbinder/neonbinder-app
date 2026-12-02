---
name: hold-a-convex-action-to-stage-a-client-race
description: NEO-718 — prove a client "arrived while the call was still out" fix with support/convex-action-hold.ts (hold one ActionResponse on the sync socket), not by pressing fast; rail handles for the Set Up wizard's skipped steps
metadata:
  type: project
---

A client race fix ("an arrival while the action is running is remembered") cannot be proved by
"press Next straight away": a hand-made set's action answers well under a second, so which branch
runs is timing, and a planted revert of the fix stays green (or flakes). Stage it on cue instead.

- `holdConvexAction(page, "module:function")` before `signIn`; `arm()` right before the click that
  makes the call; `expect.poll(() => hold.holding()).toBe(true)` proves the call was answered and
  held; act; `release()`. The server ran the action already (its writes are live); only the
  client's promise waits, as a slow action would look.
- Assert the in-between state the hold makes perceivable (Set Up Fetch: headline paragraph
  "Fetching…", Next `aria-disabled`, rail step still skipped), then the settled state after release.
- Plant both halves: the server change AND the client fix each went red at the same rail assert.

Set Up wizard rail: link names are `"<Step> , skipped Not in this set"` / `"<Step> , not done"`;
match with `toHaveAccessibleName(/^Reconcile inserts\s*, skipped\s*Not in this set$/)` so the rail
flips live. Phone: open the disclosure `/^<Step> · \d of 8$/` on each new step (it closes on step
change). Map Base options are substring-named: "Checklist base section: BASE CARDS" also matches
"… BASE CARDS RED", so use `exact: true` when the checklist has a base-child section.

**Why:** the coverage brief asked for a "no waiting" race path; measured, it is a timing coin.
**How to apply:** any spec proving a client wait/re-run around a Convex action. Related:
[[fake-a-convex-query-value-over-the-websocket]], [[patterns_set_up_wizard_specs_and_full_page_axe]].
