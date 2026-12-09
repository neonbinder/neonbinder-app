---
name: dashboard-sync-status-set-handles-neo759
description: Dashboard Sync status set article (NEO-759) — crew lead copy, "On our crew" pill, per-set sr-only status line, DemoReport focus, order proof
metadata:
  type: reference
---

Dashboard Sync status (`app/dashboard/screen/SyncStatus.tsx`), after the NEO-759 audit round:

- A set is `article` named by its h3 + sr-only tail: `"<set label> on <Platform>"`. Errors-first: `sync.getByRole("article").first()` + `toHaveAccessibleName` proves the pink set leads.
- Lead (`heldLead`): crewFix "all" ends `"Our crew has to fix this one, so give us a shout."` (gone once the crew marks it fixed); seller-only ends `"Fix it on the card…"` / `"Fix each one on its card and it goes up next sync:"` with the count, so the lead's number pins "Show all N".
- EVERY pink tile (reportable reason) wears the pill text `"On our crew"`; it is inside the tile link, so it is part of the link's name. A yellow tile never has it: `tile.getByText("On our crew", { exact: true })` count 0 is the seller-fix proof.
- Show all: one sr-only `LiveLine` (role=status, no name) per article that can Show all. Folded `toHaveText("")`; demo open `"Showing all N held back in <set> on <Platform>."`; a real loadAll read says "Pulling every held-back card in …" first; a failed read shows "Couldn't pull the full list." + button "Try again to pull the held-back cards in <set> on <Platform>". Scope `article.getByRole("status")`.
- Demo (no crew) draws `DemoReport`: button "Report to our crew about <set> on <Platform>"; press → focused `<p role=status>` "Reported to our crew about …" (filter status by hasText; status has no name).
- DOM order in a set: failure, lead, pink tiles, Report, yellow tiles, Show all — prove with boundingBox y (one column on a phone too).
- Seed `syncError=1` holds the copy back for noPrice too, so a failed set also has a yellow tile and the "Fix it on the card" lead.
