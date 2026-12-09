---
name: dashboard-sync-status-set-handles-neo759
description: Dashboard Sync status set article (NEO-759/762) — crew lead copy, "On our crew" pill (not on refused cards), branded set label, per-set status line, DemoReport focus, order proof
metadata:
  type: reference
---

Dashboard Sync status (`app/dashboard/screen/SyncStatus.tsx`), after the NEO-759 audit round:

- A set is `article` named by its h3 + sr-only tail: `"<set label> on <Platform>"`. Errors-first: `sync.getByRole("article").first()` + `toHaveAccessibleName` proves the pink set leads.
- Lead (`heldLead`): crewFix "all" ends `"Our crew has to fix this one, so give us a shout."` (gone once the crew marks it fixed); seller-only ends `"Fix it on the card…"` / `"Fix each one on its card and it goes up next sync:"` with the count, so the lead's number pins "Show all N".
- A pink tile whose reason only the crew fixes (noLink, noLeague, titleTooLong, sharedLink...) wears the pill text `"On our crew"`; it is inside the tile link, so it is part of the link's name. A yellow tile never has it. NEO-762: a REFUSED card (`rejected`) is pink and the set still offers Report, but it has NO pill and the lead is the seller-fix one ("Fix each one on its card…"), never "Our crew has to fix". A spec that needs the crew framing seeds a crew-fix reason, not `rejected`.
- Real dashboard set labels carry the brand (`ListingLabels` brand: "2026 Topps <set> Slabs"), unlike Sync status tab's checklist title: find the article by `new RegExp(`\\b${set}\\b.* on <Platform>$`)` on the minted set name. Refused tile text = `"<Platform> turned this one down. Reason: <detail>."` (one join everywhere).
- Show all: one sr-only `LiveLine` (role=status, no name) per article that can Show all. Folded `toHaveText("")`; demo open `"Showing all N held back in <set> on <Platform>."`; a real loadAll read says "Pulling every held-back card in …" first; a failed read shows "Couldn't pull the full list." + button "Try again to pull the held-back cards in <set> on <Platform>". Scope `article.getByRole("status")`.
- Demo (no crew) draws `DemoReport`: button "Report to our crew about <set> on <Platform>"; press → focused `<p role=status>` "Reported to our crew about …" (filter status by hasText; status has no name).
- DOM order in a set: failure, lead, pink tiles, Report, yellow tiles, Show all — prove with boundingBox y (one column on a phone too).
- Seed `syncError=1` holds the copy back for noPrice too, so a failed set also has a yellow tile and the "Fix it on the card" lead.
