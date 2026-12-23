---
name: extract-the-mutation-body-when-another-gate-reuses-the-rule
description: When a server rule (a write plus its follow-down) must run from a second public function, export the body as a `...Of(ctx, args)` helper; the original mutation keeps requireAdmin then calls it
metadata:
  type: reference
---

A public mutation cannot call another public mutation, and re-deriving its write is the NEO-653 sin. Move the handler body to an exported `xOf(ctx: MutationCtx, args)` with NO auth inside, make the original `await requireAdmin(ctx); return xOf(ctx, args)`, and have the second public function gate itself. Two pins go stale and need updating in the same change: source-slice tests that expect the gate and the work in one handler (`publicFunctionAuth.test.ts` NEO-773 slice), and a note in the helper's doc comment naming its only other caller. Slice a helper body up to the NEXT export, not a fixed 3500 chars, or the slice runs into the public wrapper and a `not.toContain("requireAdmin")` fails.

How to apply: reusing `setSelectorOptionFeature`, `eligibility` and the like from `setUpTotals` / `setUpStatus`.
