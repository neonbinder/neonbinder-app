---
name: patterns-real-account-capture-create-flags
description: One-time real-account capture recorders: every create needs its own may-have-landed flag; a list-sweep undo cannot see hidden objects
metadata:
  type: project
---

When a recorder creates objects on a real marketplace account and cleans up in a `finally`:

- **Every create call re-arms the "may have landed" flag before it is sent**, not only the first. NEO-749: the first POST set `unknownCreate = true` before sending, but a later duplicate-create probe did not, so a timeout or 5xx on it reported "the cleanup removed what the run made (verified)" while a slab stayed on the account. Proved with a scratch script against `dist/` using the test stub (second POST lands then throws TimeoutError).
- **A sweep-based undo only finds what the list shows.** If the capture object is created hidden (not for sale, draft, unpublished), a "delete everything titled X in the for-sale list" undo prints "nothing found" and exits 0 for exactly the case it exists for (a create whose id was lost). The failure text and the undo's empty result must say what the sweep cannot see.
- **Docs that show `VAR=... node cli.js`** invite typing the literal into shell history; for a credential the owner cannot rotate, the docs must show a vault substitution or `read -rs`.
- Deleting from `process.env` does not scrub the kernel's initial environment block (`ps -E` / `ps eww`, same user); fine for a one-shot local run, worth one README line.

**Why:** the brief's claim "bounded side effects, verified" is the thing to try to refute; the verification text is what the operator trusts.
**How to apply:** for any `*-capture` recorder, list each write call and check the flag is set before it and cleared only on a definite answer; then ask whether the undo can see the object it would need to delete.
