---
name: patterns-sets-to-build-list-and-set-deep-link
description: NEO-780 /admin/sets-to-build tab (moved off the hub) - seed fills it with hundreds of 2026 BSC sets, listed once the oldest year is saved as 2026, 50 newest shown; following a row starts a real-set fetch; prove ?set= deep links on 2024 Topps Chrome
metadata:
  type: reference
---

- **Since NEO-1159 the list runs from a saved "Oldest year" to the current one; nothing saved = the current year
  alone.** The seed's BSC sets are 2026 and 2024 Baseball, so in 2027+ a fresh seed lists NOTHING (no dashboard tile)
  until a spec saves 2026: `coverSetsFrom(page, SEEDED_SETS_YEAR)` in `support/sets-to-build.ts`. The value is global to
  the deployment and no E2E reset clears it: only ever widen it. "It widens" holds on every run only as 2026 -> 2024
  (the start state may already be 2026); do it late, so no worker that read "nothing saved" can save over it.
- The spec's newer-year branch (`if (foundYear > FIXTURE_YEAR)`) is skipped on any deployment that already saved 2026,
  and a reseed keeps that value: a green run may not have run it. Locally, save the current year first with a throwaway
  spec (`saveOldestYear`), run with `--fresh`, then look for that `accessibility: ...` step title in the run's JSON.
- The MCP `sets_to_build` answer is asserted in `mcp-set-building-clears-a-pending-name...` (quickest spec with a key,
  not fresh-only). `yearOptions` starting a year late reds its "start at the newest" line.
- The seed's year-wide 2026 Sets sync (setup.spec, Baseball) leaves ~350 BSC sets with no Base, so the
  page's h2/region reads "Sets to Build , N+" (bare "Sets to Build" until the once-on-mount read lands, so
  wait on the counted name) and shows only the 50 NEWEST by set creation. A seed-created set you
  pick is almost never among them; only a set row created after the seed (a new Sets sync) would be.
- Never click a row's door on a seed set: the Set Up wizard (NEO-691) and the Set Builder cascade (first-entry
  Variant Types sync) both start that set's BSC fetch, an unregistered write and usually an unrecorded 501.
  Read the rows instead: `toHaveAccessibleName(/^(Set up|Sync) <year> /)`, `toHaveAttribute("href", ...)`.
- The `?set=<id>` deep link works for ANY set id: take the id from `drillToSet(page, env)`'s URL (2024 Topps
  Chrome, read-only, types already synced), `goto("/admin/set-builder?set=<id>")`, assert the rewritten
  `?sport&year&brand&set` URL and `columnSelection` per column (Sets name may carry a suffix: regex).
  Back after it lands on the page before (replace, not push); planting `replace` off reds the goBack assert.
- Bad id: `getByRole("status").filter({ hasText: "That set isn't around anymore. Pick one below." })`; URL
  is bare `/admin/set-builder`. --expect with that apostrophe text did not match the error; use the line number.
- Non-admin: `signIn("/admin", { account: "new-profile" })` redirects to /dashboard (no admin role).
- Since f1df2a86 the list is its own tab, `/admin/sets-to-build` (nav "Admin sections"; since be8ef1ac it is
  the 1st link, then Set Builder, then Players; order proved by `nth(i)` + `toHaveAccessibleName`, aria-current="page" on it). The hub card's link
  name starts "Sets to Build Sets that still need building"; the tab's is exactly "Sets to Build" (use exact: true).
  Dashboard tile: "N sets to build Open Sets to Build", href /admin/sets-to-build. Wizard/Set Builder Back
  returns to the tab. A tab-order plant reds early (before the build), so the seed stays usable for the
  final unplanted run: seed -> plant --expect -> run --project both, no second --fresh.

**Owning a listed set (follow-up):** Tennis carries a BSC id and NO SportLots id, so Tennis > current year >
All Brands is BSC-only in both modes and its year-wide sync adds only ~8 sets (all newer than the seed's,
so inside the visible 50). `openOneMarketplaceSetBase` there creates the sets AND the set's Variant Types,
which the wizard needs: a set with no Base type gets a "Set up" row, but the wizard refuses it ("Set Up is
for a set with no cards yet.", eligibility wants exactly one Base). List label = year + brand + set
("2026 Panini Panini Instant"). Row locator: `section.getByRole("listitem").filter({ has: page.getByRole(
"link", ...) })` (a section-rooted `has` never matches). Pair "row gone" with the row after it in
`allInnerTexts()` order (older; newest first). Hand card + delete flips Set up -> Sync -> Set up live.
A pasted 4-row "No Team" checklist matching BSC skips Match Cards. Plant without a convex push: drop the
fetch lines from the spec; the row stays and `toHaveCount(0)` reds.

**Needing a set of a new year: check BSC has the year first** (the Tennis 2026 fixture itself no longer dies on Jan 1). One unauthenticated storefront call answers it:
`search/shop/results` with `filters: { year: ["<Y>"] }` and no sport filter (`totalResults`, then per-sport
`aggregations.year`). On 2026-12-10 it returned 0 for 2027 in every sport (2026: 3.3M), so no 2027 fixture
could be picked yet; re-check in late December or January before building the year map.

**After NEO-779 (link mode) and per-row door reads.** The door is the wizard's `setUpStateOf(...).eligible`:
a hand card on the Base leaves the set linkable on BSC, so the row STAYS "Set up" (no Sync flip). The wizard
then shows the build Checklist (getByLabel "Upload checklist"), not "Uses this set's cards": `eligibility.linking`
follows the run's own stamp, and the run started on the first (empty) visit is unstamped and unfinished.
Sync is proved on a year set with no Variant Types (Tennis 2026 `Topps Graphite`, recorded): following it,
the Set Builder syncs Base/Insert/Parallel (wait with `expectStepWithSportLots` + `VARIANT_TYPES_SYNC`), and
after Back the remounted row reads "Set up". Each row's link arrives after its own door read, so key a row
by its label (`filter({ has: page.getByText(label, { exact: true }) })`): a link-keyed `toHaveCount(0)` is
vacuous while a door is pending. `--expect 'spec.ts:<line>'` does not match; expect locator text instead.

**Show more (NEO-1142).** The list shows 50 a page. From 2024 the seed gives over 100 sets, in Baseball alone too, so a
press leaves a third page and the button (and the keyboard) stays. The signal that a page landed is the sr-only line
"Showing 100 sets[ in <Sport>]" plus the row count; the h2's number is the whole total and does not move. Compare the
two reads by label + sport: first 50 unchanged, next 50 none of them. Plants in `SetsToBuild.tsx`: `disabled` for
`aria-disabled` while reading (focus), `cursor` left out of the action (the same page again), `mine` no longer tied to
its `list` plus a no-op `reset` (a sport change keeps page two). The spec is fresh-only: each plant needs `--fresh`.
