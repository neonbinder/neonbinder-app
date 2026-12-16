---
name: reference-neo852-title-short-names-tests
description: NEO-852 team titleShortNames test recipes - fixtures where the list changes a stored title, break-check driver, equivalent mutants
metadata:
  type: reference
---

- Files: `features/generateListing.teamShortNames.test.ts`, `features/preNeo852.forms.test.ts`, `preNeo852.refresh.test.ts`, `teams.titleShortNames.test.ts`, `parallelCopyTitles.teamShortNames.test.ts` (copies the neighbour's mocks).
- A "generated before the list" path test only bites when the stored title differs from today's build AND from the post-action rebuild. With a team that is dropped pre-list (no sport word) a No Team / link path can't tell recognition from keep. Recipe that works: split team ("Tohoku" / "Rakuten Golden Eagles") + list ["Eagles"] + set "Fan Stars League PL Promo V1 Gold Foil Edition": pre-list bare card says the nickname, today's build says "Eagles".
- A set-name box only shows in the title when the title needs it; assert the rebuilt title equals `titleForStoredCard`, not that it contains the box.
- `carriedTitleRest` only returns a rest for titles that carry the description once and nothing team-ish after; use a no-sport fixture so the pre-list title is the bare head.
- Latent team (variation name = team name): a longer listed entry never fits, so order-vs-shortest is only provable with ["Eagles", "Eagle"].
- Equivalent mutants: filtering list entries by `< full length` (a longer entry can't fit once whole didn't), the `unchanged` skip in saveTeamFields (same patch value).
- Break-check driver: python loop that replaces one string in a product file, runs the files, `git checkout -- file` in finally.
- eslint ignores `*.test.ts` under convex (warning "File ignored"); typecheck doesn't cover them either.
