---
name: neo729-bsc-axis-copy-source
description: NEO-729 bscAxisFrom - a client-named row whose marketplace slots get COPIED onto other rows; what made the guard hold and the one gap (level arg)
metadata:
  type: project
---

A public admin mutation arg that names a row to copy marketplace slot ids FROM
(NEO-729 `bscAxisFrom` on `storeReconciledOptions`, reused by
`convertToInsert`) is a cross-scope write vector. What held:
- one shared guard (`loadBscAxisRow`) for every door: parent kind checked from
  the NB title, source row kind checked, `source.parentId === parent.parentId`
  (same set), source must actually carry the tagged slot; refusal before any read
  or write; tests for another set's axis, wrong kind, no parent.
- the copied facet is server-derived; items carry no client facet arg; the only
  other `variant`-tag door (`attachPlatformIds`) refuses non-variantType rows.
- existingId tier-0 resolves only against the sibling snapshot.
- conversion carries ids by slot and remaps card src through `moveCards`; the
  same-set guard also keeps collector copies inside one set.
Gap worth checking on the next such arg: the guard checked parent and source but
not the call's `level`, so a malformed admin call could tag a non-insert row.

**How to apply:** for any "copy slots from row X" arg, grep that every door calls
the same guard, the guard binds X to the call's parent scope, and the `level`
arg is bound too. See [[neo293-facet-remap]], [[convex-auth-boundary]].
