---
name: patterns-request-thread-plants
description: NEO-720 planted breaks for the request-thread specs - where each break goes, which line reds, and two traps (a server-refused client plant, an --expect one step too late)
metadata:
  type: feedback
---

Planted breaks that turned the NEO-720 request-thread specs red (desktop, `--expect`, no re-seed):

- Settle helper no-op (early return in `settleAwaitingRequests`): red at the crew row's `toHaveCount(0)` after the clean finish. The seed hop's finish calls the same helper, so one plant covers both the drain and the hop.
- Swapping the awaiting states in the `lib/` helper: red at "Sync to see it land." Add a comment-only edit to a `convex/` file in the same `--edit` list, or the server never receives the `lib/` change.
- Removing the Requests page's providers: the page stays up, and the thread's `Sync <set>` button is what goes missing. That button is the red line, not the page heading.
- Chip parsers returning null: red at the Closed radio's `toBeChecked`.
- Nav badge text null: red at `toHaveAccessibleDescription("1 unread")`.
- eBay drain ignoring the card's league: red at "1 listed" after the thread's Sync.

Traps:
- **A client-side plant can be refused by the server.** Dropping a required close note on the client only makes the server refuse the close (note required). Plant the server's message write instead: the close still succeeds, and only the body is lost.
- **A missing body reds one step early.** A crew close with no body is not news, so the collector's crew row leaves and "New reply" never shows. Write the `--expect` regex so it matches that earlier step as well as the reason text.
- `e2e-run wait --slice 170` blocks on a plant started in the background (no polling needed).

**Why:** NEO-720 coverage-audit plants, 2026-12-03. **How to apply:** re-planting these specs after a change to requests/crew-desk code. Related: [[patterns_request_thread_specs_second_tab_crew]], [[patterns_checklist_total_and_lib_plants_reaching_convex]].
