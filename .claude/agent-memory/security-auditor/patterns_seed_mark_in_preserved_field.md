---
name: seed-mark-in-preserved-field
description: A test-seed mark stored in a field the product writer preserves or prepends to survives the takeover, so clear/seed later treat a real row as seeded
metadata:
  type: project
---

A testing.ts seed that marks its row by putting a sentinel into a product field (NEO-774: `"(Test) "`
in `myslabsListingLinks.previousSlabIds`) is only safe if every product writer of that field
*replaces* it. The MySlabs link writer patches the row and *prepends* replaced slab ids, keeping the
old list, so the mark rides along for up to N replacements. Once the row's other fields cycle back to
the seeded shape (`posting`, no slab id), the clear deletes and the seed `replace`s a drain-owned
link (loses a remembered slab id = late-sale routing and invariant 5), on test deployments.

**Why:** the seed's own comment claimed "a real drain write replaces the list"; reading the writer
showed it does not. Comments describing another module's write behaviour are claims to verify.

**How to apply:** for any "is this row seeded?" predicate, grep every writer of each field it reads
and check patch vs replace. Prefer a discriminator the product writer always sets and the seed never
does (here `lastPushedAt`, set on every drain write) plus an exact-shape check (`list == [MARK]`).
Also check whether the sentinel lands in a field another path treats as truth (sale routing reads
`previousSlabIds` as slab ids; harmless only because real ids are decimal). Related:
[[testing-seed-fixture-audit-pattern]], [[patterns_testing_endpoint_gate]].

**Fix shape that held (delta audit):** predicate = writer-only fields absent (`lastPushedAt`, `pushed`; the
link writer sets `lastPushedAt` on BOTH its insert and patch branches, verify both) + exact `[MARK]` list +
seed-shaped status. Status-only patchers (release, unconfirmed sweep to `ended`) leave it seed-shaped, which
is correct: the row is still the seed's. Test it by driving the real writer through posting, live, posting.
