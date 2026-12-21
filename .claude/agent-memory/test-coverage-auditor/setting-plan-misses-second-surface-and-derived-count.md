---
name: setting-plan-misses-second-surface-and-derived-count
description: E2E plans for a new per-binder setting or a new action button tend to prove one surface and the headline effect only, skipping the drawer twin, the derived counts and the per-side list split
metadata:
  type: feedback
---

Recurring gap in E2E plans (seen NEO-925, Add cards "Fits" buttons plus smart-binder settings):

- An action added to an Add cards review tile is usually ALSO added to the review drawer (`Drawer` in RealAddCardsTab). Plans prove the tile tap only; the drawer path (its own save-then-move-on callback) goes unproven live.
- A "display only" setting (e.g. show every parallel) also changes derived numbers elsewhere: the binder cover's "N have, M need" and the dashboard checklist percent (`smartChecklistCount`). Plans assert the slots appear and skip the counts.
- A strip whose links now open on two sides (Collection vs Inventory) splits the up/down walk list per side; unit tests check hrefs but not the walk list. Ask for a test that the panel's next/previous stays on its side.
- A default flip (copies off) is a stale-spec risk only where a spec files a card and then re-opens the suggestion dialog expecting it; grep for a second open of the same dialog after an Add.

**Why:** these are the parts a coverage plan written from the headline story leaves out; each is user-facing.
**How to apply:** when auditing a plan with a new button or setting, list every surface rendering it (grep the component for the new subcomponent) and every reader of the new setting field (grep `settings?.<field>`), and map each to an assertion.
