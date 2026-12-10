---
name: reference_fault_after_the_router_via_res_locals
description: Fake faults run before the router; a fault that must act AFTER the write (lost create) sets res.locals and next(), the router swaps the answer
metadata:
  type: reference
---

In services/fake-bsc the `faults()` middleware runs before the router, so a fault can only replace the answer by answering itself. For "do the write, then lose the answer" (`myslabsLostCreate`) set a `res.locals` flag and `next()`; the router checks it where it sends and swaps a 201 for a 503 (only for that op and that status, so a refused create keeps its own 400).

- The rule's `times` is spent at match time, before the router, so a refused create also spends one; document it.
- Restrict such a kind in `readFaultRules` to the exact method and template (no `*` method, no wildcard template) or a GET would eat the count.
- With a blind list the fake's slab count is only readable through `/__fake/myslabs/slabs?ns=` (`total`); tests that counted via the API list must switch to it.
- A fresh worktree has no `services/fake-bsc/node_modules` (main has none either): `npm ci` there before `npm run build`.
