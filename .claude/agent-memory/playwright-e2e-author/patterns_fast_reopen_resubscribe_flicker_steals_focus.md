---
name: fast-reopen-resubscribe-flicker-steals-focus
description: A panel whose Convex queries go "skip" on close and resubscribe on reopen flashes a skeleton one round trip later, unmounting a just-focused input (NEO-781)
metadata:
  type: project
---

Closing a panel that passes `"skip"` to `useQuery` and reopening it within about one
server round trip shows the OLD local result at once (the client still holds it),
then the server's transition for the earlier Remove drops it (`undefined`, skeleton),
then the re-Add brings it back. Any element rendered from that data REMOUNTS (new
`useId`, e.g. `aria-controls="_r_28_-popup"` then `_r_2h_`). A once-only "focus the
deepest box" effect focuses the first copy and never the second: `toBeFocused`
reads "inactive" with the panel open and no ring.

**Why:** NEO-781 mobile red, Add cards Set panel: Enter-on-empty fold, then the
spec clicked the Set button ~40 ms later. 5/5 alone on mobile passed; the window
is a round trip, so it shows on a loaded deployment (a `--project both` run).

**How to apply:** when a toBeFocused red's call log resolves the locator to two
different generated ids, read the trace's screencast frames (`type:
"screencast-frame"`, files under `screencast/`) across the wait: ring, skeleton,
ring gone = this. It is a product race, not a spec problem; keep the assertion.
Fixes are product-side: keep the queries subscribed while the owner is mounted,
or hold the last loaded items for unchanged args so the column never swaps to a
skeleton.
