---
name: navigation-type-tells-a-push-from-a-forward
description: A history entry's state survives Back/Forward, so "arrived by Next" must also check useNavigationType() === "PUSH"; tests need a push harness
metadata:
  type: reference
---

State carried on a `navigate(..., {state})` entry stays on that entry. A flag read from `location.state` on mount ("arrived by Next, so auto-save") fires again on a browser Forward onto an entry the user left before the step consumed it. Pair it with `useNavigationType() === "PUSH"`: Forward, Back and a refresh are `POP`.

**Why:** NEO-724 Map Base auto-confirm. **How to apply:** in a test, a MemoryRouter initial entry is a POP, so to test the arrival render at "/" and `navigate(..., {state})` from an effect, mounting the step only once the search matches. A live region that must say something only for the push keeps the sentence in the pushed entry's state and sets it with the "compare key during render" pattern, clearing on POP and keeping on REPLACE.

Also: another agent may mutation-test your file in the same worktree (a stray `|| true` in a prop) — if a green test goes red with no edit of yours, read the file.
