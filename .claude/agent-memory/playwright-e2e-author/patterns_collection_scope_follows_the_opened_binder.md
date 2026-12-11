---
name: patterns-collection-scope-follows-the-opened-binder
description: Collection Binder scope is page-wide and opening a home binder on My Binders re-scopes it; catalog search hits depend on other specs' sets; eslint prefer-locator flags `page*` names
metadata:
  type: project
---

Three lessons from NEO-794's owned-card specs (both went red in CI at lines that had never run locally):

1. **The Collection's Binder scope is page-wide and lives on the URL (`scope=`).** Opening a home binder (Main) on My
   Binders scopes the WHOLE page to it on the same push, so My Cards then reads "Every card I own in Main" (heading, rail
   detail, list name all gain " in Main"). A spec that wants the unscoped shelf picks All on My Cards' OWN picker
   (`page.getByRole("combobox", { name: "Binder" })`): the Checklists picker sits inside the checklist region, so a
   locator scoped there does not reach My Cards. A pick replaces the history entry, so Back still steps to the binder.
   Resetting to All earlier (on Checklists) does not survive opening a binder.

2. **A catalog search's first page belongs to whoever built the newest matching sets.** Equal matches rank newest first,
   so on CI the 50 "chrome" hits were all another spec's 2026 set. Never assert the seed's set appears among the hits;
   derive exclusions from what is on screen and let an empty set be legal. See also
   [[patterns-shared-capped-list-judged-by-a-pre-sync-snapshot]].

3. **`playwright/prefer-locator` is a name heuristic.** A locator variable whose name starts with `page` (`pageBinder`)
   draws "Prefer locator methods instead of page methods" on `.selectOption()`. Name it for its place (`myCardsBinder`).

**How to apply:** when a spec crosses Collection tabs after opening a binder, read the scoped names from the product
(`OwnedShelf.tsx` title/`scopeNote`, `mode.tsx` `scopeFromParams`) before asserting a heading.
