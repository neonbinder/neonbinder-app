---
name: shared-row-must-not-cache-a-per-caller-hold
description: A hold/skip rule computed from the CALLER's own facts must not be written onto a shared row; make no row and let the reader re-apply the rule, or the second reader inherits the first's answer
metadata:
  type: reference
---

A queue row keyed on (leaf, kind, name, sport) is shared by every reader of the
leaf. If `enqueue` marks it "held" from one caller's facts (a preselect, history
ids), another caller with different facts reads that answer as truth.

Fix shape (NEO-694 `tidyLookups`): `enqueue` inserts no row for a held name and
returns `null` for that item; the reading query re-applies the rule from the
reader's own args BEFORE it reads any row (held answer needs no row; a name not
held and with no row reads `missing`, so that client queues it). A client that
gets a `null` id must neither run nor loop on it; "Add anyway" enqueues the
name WITHOUT the facts so nothing holds it.

Bounded enqueue: cache card-level reads per cardId inside the call (an optional
`cardFacts` argument on the shared reader), cap facts-carrying items per call,
chunk the client to match, refuse over-long id arrays with ConvexError rather
than slicing, and catch only ConvexError around the hold read.

Metering a registered mutation in convex-test: `fn._handler(ctxWithCountingDb,
args)` inside `t.withIdentity(..).run`, with a Proxy over `ctx.db`.
