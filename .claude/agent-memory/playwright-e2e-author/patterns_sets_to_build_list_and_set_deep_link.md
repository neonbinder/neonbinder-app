---
name: patterns-sets-to-build-list-and-set-deep-link
description: NEO-780 /admin "Sets to build" - seed fills it with hundreds of current-year BSC sets, 50 newest shown; following a row starts a real-set fetch; prove ?set= deep links on 2024 Topps Chrome
metadata:
  type: reference
---

- The seed's year-wide current-year Sets sync (setup.spec, Baseball) leaves ~350 BSC sets with no Base, so the
  hub section reads "Sets to build , N+" and shows only the 50 NEWEST by set creation. A seed-created set you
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
- Dashboard tile's accessible name is "N sets to build Open Admin" (with the space).
