---
name: patterns-fake-card-scoped-fault-fallthrough
description: fake-bsc faults(): a request with no namespace scope but a non-null cardId reads card-scoped rules from EVERY namespace; a new cardId source on a bearer-scoped surface reopens that path
metadata:
  type: project
---

In services/fake-bsc `faults()` (src/app.ts), rule lookup is: scope has `ns` -> that
namespace's rules; else `cardId === null` -> no rules; else
`state.cardScopedFaults(prefix?)` -> card-scoped rules of every namespace (or every
namespace under an `x-nb-fake-ns` prefix). That fallthrough exists on purpose for the
BSC background lane (card listing calls carry no BSC token).

**Why it matters:** any diff that starts deriving `cardId` for another area (eBay,
MySlabs, ...) silently opens the fallthrough there: a tokenless or bad-bearer request
naming a card consumes another namespace's `times` and gets the fault body instead of
the 401 the router would give. NEO-770 (MySlabs `myslabsRefusal`) did exactly this.

**How to apply:** when a diff changes the `cardId:` line in `faults()`, check what a
no-bearer and a bogus-bearer request naming the targeted card get, and that the
rule's `times` is untouched. Probe with a node:test file importing
`tests/helpers.mjs` `startFake` + the built `dist/` (dist must be built from the diff).
Fix shape: for bearer-scoped areas, use `[]` unless the scope has an `ns`.
