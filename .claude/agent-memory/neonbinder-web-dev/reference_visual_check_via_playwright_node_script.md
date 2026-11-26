---
name: visual-check-via-playwright-node-script
description: To look at a signed-in admin screen on a worktree's Vite, a plain node script importing playwright from node_modules signs in through /testing/sign-in and screenshots it; no spec or MCP browser needed
metadata:
  type: reference
---

From `apps/web` with node 24: `import { chromium } from ".../node_modules/playwright/index.mjs"`, open
`http://localhost:<port>/testing/sign-in?redirect=/admin/set-builder&worker=8` (a worker with saved credentials passes
the Set Builder gate; worker 0 hits "requires marketplace credentials"), wait for the page's own text (not just
`domcontentloaded`), then `page.goto` the deep link and `screenshot`. Scripts live in the worktree's `scratchpad/`.

- The first `goto` right after sign-in can land on the Clerk page: wait for a Set Builder text first.
- Another session may re-seed the shared deployment under you (ids change, your example set vanishes): build a fresh
  hand-made set through "Add custom Sets" / "Add custom Variant Types" + a pasted checklist instead of relying on one.
- A wizard step's Reconcile dialog is `role=group` inline, not `dialog`; test with its heading.
- Inputs clip placeholders: a long default needs a wider `min-w`, and a sticky name column needs `min-w`, not `w`, or an
  auto-layout table squeezes it to one letter per line.
