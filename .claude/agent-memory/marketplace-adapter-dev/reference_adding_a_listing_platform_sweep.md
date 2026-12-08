---
name: adding-a-listing-platform-sweep
description: Widening listingPlatformValidator with a third platform; which branches tsc finds and which silently take BSC's or eBay's side; how to find the rest
metadata:
  type: reference
---

A new literal in `listingPlatformValidator` breaks only `Record<ListingPlatform, …>` and
switches with no `default` (TS2366 "lacks ending return"). Every binary
`platform === "ebay" ? … : <bsc>` still compiles and hands the new platform BSC's
words. Find them with:

- `grep -rnE '(platform|marketplace)\)? *(===|!==) *"(ebay|bsc)"'` over convex, app, lib, components;
- `npx tsc -p . --noEmit` at the app root: red at baseline (~780 lines, mostly tests),
  but the NON-test errors are ~20, so diff those: the client hand-mirror types
  (`ListingPlatform` in data/types.ts, `Marketplace` in dash-labels, `ListingPlatformKey`)
  surface there, never in `npm run typecheck` (convex tsconfig only).

Things that bit:
- Seeds that loop `LISTING_PLATFORMS` (testing.ts dashboard seed, `quietPlatformOf`) write the new
  platform's rows with BSC's status word; pin them to an explicit `["bsc","ebay"] as const`.
- A status screen loop over `LISTING_PLATFORMS` shows the new platform as "Not connected" and shifts
  every E2E text; gate it on the deployment being wired (`platformOnStatusScreens`).
- `listingSettings` returns an explicit two-key object and the client `ListingSettings` is a Record:
  keep both two-key (`SettledListingPlatform`) until the UI step, or every stub and test changes.
- The poll and drain dispatch are `if (platform === "ebay") return …; <bsc body>`: make them a switch
  with a no-op arm for the new platform, and pin it with a ctx whose runAction throws.
- `convex/_generated/api.d.ts` is tracked: a new `convex/lib/*.ts` module needs its two lines by hand.
- A test helper that opens its own `t.run` must never be called inside another `t.run` (deadlock, 5 s timeout).
