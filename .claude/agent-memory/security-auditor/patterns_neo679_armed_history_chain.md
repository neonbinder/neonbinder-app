---
name: patterns-neo679-armed-history-chain
description: One-time armed self-scheduling backfill chain (NEO-679 MLB history) - what held (shared lease, per-step arm re-check, dry run = plan-by-rollback) and the gaps (unclamped range start, uncapped carried failure list, phrase only at start)
metadata:
  type: project
---

Audit of a one-time history backfill run as an armed internalAction chain that
reuses a nightly's per-club write path (NEO-679, 2026-12-02).

What held, check these first on any such chain:
- **Shared lease, not a second one**: `start` takes the nightly's own lease row;
  every step renews it first and stops on false; the record writer and the
  release both check `lease.runId === runId`; the nightly's finish releases only
  its own runId. Steps are minutes, lease is hours, so no overlap window.
- **Arm re-checked per step** (`ALLOW_BULK_LOAD`), so disarming ends the run; the
  per-write sync flag is asserted inside each apply mutation (not per step).
- **Dry run never reaches apply**: the plan phase calls the real mutation in
  plan mode, which throws to roll back. Dry run needs only the confirm literal,
  but still takes the lease (blocks the nightly while it runs).
- **Prod detection by absence of `TESTING_RESET_SECRET`** fails toward "prod",
  so an unknown deployment needs the prod phrase too. The phrase is public: a
  typo guard, not a secret; it is checked only in `start`, so a hand-called
  `step` with a live runId bypasses it (deploy-key holders only; note level).

Gaps worth grepping for:
- **Range start with no floor**: `fromSeason` validated only `<= toSeason`. A
  typo (198) walks ~1800 empty seasons, each a step plus a rewrite of a record
  that grows by one row per season (O(n^2) write bytes), until an array cap
  kills the chain with the lease held. Clamp to the earliest walkable value.
- **Failure list carried in scheduler args, uncapped**, though only the first
  25 are ever used: grows across the whole run; fails closed at the 8192
  array cap (run ends). Cap where pushed.

Fix shape that held (delta round): floor = min(firstSeason) over the walked
sport list, checked in `start` beside the other range checks; failures capped
by a single push helper used at every push site (grep `failures.push` to
confirm none bypasses it). Residual: each carried line is truncated only when
the record is written, not when pushed (bounded by count, not bytes).
A second "shared" set passed beside an existing one (standing vs night) is an
internal-arg widening only; check both reach plan AND apply, or plan and apply
disagree on who is adopted.

Related: [[patterns-neo677-nightly-external-sync]], [[patterns-mlb-sync-suggestion-review-table]],
[[patterns-neo304-armed-subtree-wipe]].
