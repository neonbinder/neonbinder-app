---
name: neo-701-undo-link-test-patterns
description: NEO-701 test recipes: counting db.get in a registered query via _handler + Proxy, undo-link fixture, nightly-after-undo harness copy, split fixture
metadata:
  type: reference
---

- Count reads inside a public query: `(fn as any)._handler`, run inside `t.withIdentity(ADMIN).run(ctx => handler({...ctx, db: new Proxy(ctx.db, {get}) , auth: ctx.auth}, args))`; wrap only `get`. requireAdmin works with the run ctx.
- Bulk-insert suggestion rows straight with ctx.db.insert (hundreds through upsertSuggestion is slow); dead playerName row = mlbName equals NB name; dead playerBirthDate = same date+year.
- Undo season is `new Date().getUTCFullYear()`; use the same in fixtures, never a literal 2026.
- Nightly-after-undo test copies installMlb/night/settle from mlbSync.test.ts (not exported); Alden Quillfeather 900101 = two-candidate, Merrick Nobirth 900113 = lone (D8 re-adopts after a dismiss).
- Split fixture: seedTidyWorld + addPlayer/printCard from lib/testing/tidy-world; playerAliases rows are token-sorted (normalizeEntityName), so assert with it.
- eslint ignores *.test.ts under convex/ and lib/ here (warning "File ignored"); lint is not a gate for them.
