---
name: patterns_set_up_wizard_two_tidy_rows_and_walk_sitting
description: NEO-681 — reaching two tidy Build rows in the signed-in Set Up wizard (buildTwoTidyRowsInSetUp); the walk's sessionStorage sitting makes a reopened walk skip already-skipped cards; Esc as a focus proof and what masks it
metadata:
  type: pattern
---

**Two tidy rows in the signed-in wizard** (`support/set-up-wizard.ts` `buildTwoTidyRowsInSetUp`):
custom-sport hand-made set via `drillToCustomSet(..., variantType: "Insert")` (an EMPTY Insert
type is enough to keep "Reconcile inserts" and Group Parallels in the run), then `Base` last and
`page.goBack()` for the door. Paste `BASE CARDS` + a second ALL-CAPS section (no digits in a
heading); lines `1 Ada Sut<token>` with NO team part = blank team (no claim). Minted players in the
custom sport: every card pink twice, no lookup. Reconcile inserts: button `Make its own set from
checklist section: <SECTION>` → textbox `NeonBinder set name for <Title Case>` → footer `Save 1 set`.
Group Parallels heading is not an h2 in embedded mode (use any-level `.first()`); footer `Next`.
The whole fixture + build is about 20 s; both rows reach "Tidy Up for <row>" inside 7 s each.

**The walk's sitting is in sessionStorage per leaf** (`nb:tidy-walk:<leafId>`, `loadSitting`).
Production's Set Builder calls `resetSitting` on every open; a host that does not (the NEO-681
BuildStep's `openTidy`/`openTidyAll`) reopens a walk whose skipped cards count as passed, so it goes
straight to done (a Tidy Up All run then jumps to the next row; the call log shows the loading
shell's "Tidy up this set" between). A spec that opens the same row twice in one page catches it.

**Esc as the focus proof:** the walk's Esc is on its scrim's onKeyDown, so Esc pressed with nothing
clicked since a row switch ends the run only if focus is inside the dialog. But TidyUpWalk repairs
lost focus itself (MutationObserver), so a planted break of the host's own focus guard
(`switchingRef` → `nowhereToFocus`) stays green: say so rather than claim the guard is covered.

Plants of BuildStep wiring ran in a HEAD snapshot on a spare port
([[plant-product-breaks-in-a-head-snapshot]]); the "fix" plant there validated the spec's tail past
the product red ([[patterns-plant-the-missing-fix-to-validate-past-a-product-red]]).
