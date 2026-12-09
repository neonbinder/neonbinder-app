---
name: patterns-neo752-add-only-parallel-build
description: NEO-752 add-only parallel build (collected cards switch rebuild to add-new) — throwing operator-edit validators on marketplace text, client mode hint that skips a confirm, where the collector guard still lives
metadata:
  type: project
---

A collected card (a `collectionCopies` row) no longer blocks a parallel build; it switches
the build to "add only the new marketplace cards". Things to re-check on any change here:

1. **An operator-edit validator that THROWS, reused on a marketplace-derived write, is a
   stuck-feature lever.** `cleanCardNameForWrite` refuses names over 120 chars (right for a
   typed edit). Called per born card inside a page mutation, one long listing name (BSC
   builds "prefix (A / B / C ...)" names, easily >120) rolls back the whole page and throws
   the action; every retry re-plans the same card. Production's checklist commit does not
   bound marketplace card names this way. Ask for a non-throwing pre-check that routes the
   card to the operator (ties) instead.
2. **A client mode hint that skips a confirm dialog needs a server binding.** The panel
   skips the "replace cards?" confirm when a subscribed query says add-only; the action
   re-decides the mode itself, so a collector removing their copy in the window turns an
   unconfirmed click into a full delete-and-recopy. Fix shape: an `expectMode` arg the
   action refuses to exceed (cf. [[patterns-neo701-undo-link-and-split]] expect-arg binding).
3. **The collector guard's home is the delete page**, computed over exactly the page it
   deletes in the same transaction; the action's pre-check and re-check are advisory. When
   auditing "no path deletes a collected card", grep added lines for `removeCardRow` /
   `.delete(` and confirm the add branch returns before the delete loop.
4. Born-card idempotency is (number, ref) on the `by_selector_option_and_number` index; OCC
   on that range serialises two concurrent add runs. It misses only if the stored number
   differs from the planned one (insertCardRow stores it verbatim today).

Related: [[patterns-neo312-parallel-rebuild]], [[patterns-listing-text-trust-path]].

## Delta: born cards take the commit's team/fill rules + a per-card range guard

5. **Per-card index-range guard** (`databaseQueries.remaining >= RESERVE` before every card but
   the page's first). Soundness = (a) the first card never defers (`canDefer = processed > 1`;
   a skipped already-held card counts as progress), (b) a deferral returns BEFORE any write or
   env push (only caches touched), then `processed--` so the action's `i += max(1, processed)`
   re-sends it, and (c) a single-card test run with the transaction limit set TO the reserve
   (pins card + page overhead + close tail <= reserve). Check (c)'s fixture is the real worst
   shape: printed teams and the NEO-645 fill are mutually exclusive (fill needs zero printed
   teams), so the worst is stored-evidence MISS (window cards on a foreign node, still read)
   + career tier answering for every player, not the stored-evidence hit the fixture used.
   convex-test counts each `db.get` and each query as one range (`trackIndexRange`).
6. Extracting a commit closure into an exported helper is safe when the internalQuery wrapper
   keeps its own size throw; diff the moved body for `args.` -> `deps.` substitutions only.
