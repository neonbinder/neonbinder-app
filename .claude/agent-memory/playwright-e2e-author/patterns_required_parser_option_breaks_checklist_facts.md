---
name: patterns_required_parser_option_breaks_checklist_facts
description: When a ticket adds a required argument to a lib/ function, support/published-checklist.ts calls the same parser and breaks at runtime; run the e2e typecheck before any spec
metadata:
  type: feedback
---

`support/published-checklist.ts` runs the product's own parser and matcher. A ticket that makes a
parser option required (NEO-915, `staffCodes`) fixes the app and the unit tests but not this helper.

**Why:** the app's typecheck does not cover `playwright/`, and the specs a builder runs may not call
`checklistFacts`, so the break would first show in CI across every spec that does.

**How to apply:** on a diff that touches `lib/checklists` or `lib/cards`, run
`npm run test:e2e:typecheck` first. A quick runtime proof with no browser: a scratch `tsx` script
that calls `checklistFacts` for every entry of `CHECKLISTS`.
