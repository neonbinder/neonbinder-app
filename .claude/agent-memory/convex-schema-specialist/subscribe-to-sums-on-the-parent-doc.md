---
name: subscribe-to-sums-on-the-parent-doc
description: When a subscribed read sums many count rows, keep the few sums plus a version on the parent doc the writer already patches; read the row list on demand, paged, version-checked
metadata:
  type: project
---

NEO-815 (2026-12-14): the big-box desk subscribed to every section row of a
box (1,979 docs, 584 KB on a 25.7k-line box), re-run on every box write. Fix
that measured 1 doc:

- The writer (`moveSections`) and the build already compute per-key deltas.
  Apply the same deltas to a handful of sums (one per box row) and bump a
  `version`, stored inside the container's `sections` state. Same writer,
  same transaction, so the sums cannot drift apart from the rows except
  together; the recount test helper pins both.
- OCC: the container is already in every box write's write set (`count`).
  The only write that gains a container patch is a row move inside one box.
- The subscribed query maps the container doc only (a pure function of the
  doc, no ctx: the signature proves it reads nothing else).
- The full list is an on-demand paged query (`.paginate`, 1,000 rows) that
  returns `version`; the client restarts if pages disagree, and re-reads when
  the subscribed `version` moves. `version` catches writes that move no sum
  (a re-point of set/variant, a private card approved onto the catalog).
- Drift: any sum that would go negative clears the whole state, like the rows.

A new required nested field on a branch-only field is fine (no prod rows), but
the worktree deployment holds old-shape rows: push once with the fields
optional and `--typecheck disable`, clear the old states with a scratch
internal mutation, then push the required schema. Delete the scratch module.

Measuring readDocs without the CI log: a scratch internalQuery that wraps
`ctx.db` in a Proxy counting `get` and the terminal query methods per index,
calling the real reader helpers. Reuse it; it matched U2's numbers.

Related: [[dealer-order-paging-without-a-sort-key]], [[running-total-over-summary-rows]],
[[convex-occ-read-set-is-the-third-budget]].
