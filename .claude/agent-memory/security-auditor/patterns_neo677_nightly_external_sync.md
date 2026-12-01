---
name: patterns-neo677-nightly-external-sync
description: Nightly external-source sync (MLB, NEO-677) — what held (plan-by-rollback, per-write flag, projected suggestion reads) and the gaps (window anchored to last full success grows, unbounded body reads in a V8 action, apply not re-capped; delta: overrun stop vs apply-only guard, carry value limits)
metadata:
  type: project
---

Shape that held in the NEO-677 audit (2026-11-28):

- **Plan-by-rollback is write-safe**: a plan chunk is the real internal
  mutation ending in `throw new ConvexError({ plan: counts })`. Convex rolls
  back db writes AND `scheduler.runAfter` on a throw, so nothing persists. Check
  only that every plan write path is inside the throwing mutation; state rows
  (lease, lastRun summary) written by separate mutations are the one exception
  and must be documented.
- **Flag asserted in each apply mutation**, not only at the cron entry, so a
  hand `npx convex run` of a write chunk with the flag off refuses.
- **Admin approve of a suggestion**: the id it writes comes only from the stored
  row (never args); args carry only a choice constrained to the row's own
  candidate list; live re-check first (stale = no-op); single bounded loader row.

Gaps worth looking for in any such sync:

- **Delta window anchored to "last fully successful run"**: one failed fetch
  out of hundreds makes the pass `partial`, the cursor never moves, and the
  window grows every night without a lower clamp (season start). Clamp it, or
  give the window its own cursor advanced on its own successful read.
- **Whole-window responses accumulated in one default-runtime action** (64 MiB):
  `response.json()` with no byte cap, several windows in flight, rows
  concatenated before reduction. A large first night or a broken upstream OOMs
  the step, which is uncatchable: the chain dies holding its lease. Want a
  streamed byte ceiling and reduce-as-you-go.
- **Safety stop counted on the plan, apply re-fetches**: apply is not re-capped,
  so an upstream change between phases passes the thresholds.
- **Testing seed that plants an external id** onto rows found by name: non-prod
  only, but restrict planted ids to the synthetic range so shared dev never
  gets a real one.

Delta round (fix commits) — what to check when the gaps above are fixed:

- **Apply-overrun stop vs a guard only the apply sees**: if the plan computes a
  night-wide fact (e.g. shared targets) only at its end and hands it to apply,
  apply raises rows the plan never counted. A stop at "plan count + small
  margin" then fires on the fix's own output, and `override` cannot lift it
  (override drops only the threshold, not the plan bound). Fold the extra into
  the plan counts handed to apply.
- **Accumulators in a `v.any()` carry re-scheduled every step**: scheduler args
  are Convex values (object entries and array lengths are capped server-side;
  1024 / 8192 per the docs). A per-night `Record<id, ...>` keyed by every
  touched row breaks `runAfter` outside the step's try, killing the chain with
  its lease held. Cap and fail closed, or keep it in a table.
- Bounded reader that held: declared-length refusal, then a running byte count
  on the decompressed stream, under the same AbortSignal timeout as the fetch.

Round 3 (carry caps, field seed, outside-sport holder):

- **Carry caps that held**: each capped list is checked where it is built and
  `halted` is set before the list is stored; the step dispatcher skips every
  later step on `halted`, and `scheduleNext` wraps `runAfter` so a refused
  argument finishes the run (lease released). Check all three, not one.
- **"Add a sport to the holder" approve**: safe when the choices are exactly
  `[the one holder of the id]`, the live re-check requires holders == [target]
  AND not-in-sport, the sport id is resolved server-side, and "new" is refused.
- **Testing field seed by exact name, deployment-wide**: the id-range guard
  (>= synthetic floor) is not enough when the patch REPLACES an existing real
  id on the found row; refuse when the row already holds a real id. A GET page
  that auto-runs the seed on load is a lure-an-admin write on previews (house
  pattern; non-prod only).

Related: [[patterns-public-surface-prs-skip-the-guards-file-pins]],
[[patterns-testing-endpoint-gate]], [[patterns-neo676-id-first-link-pass]].

Adding a feed to the sync (NEO-678, coach roster + draft) — the checklist that held:

- The new write mutation goes through the same plan-or-apply wrapper (so the
  per-write flag assert covers it) and the same chunk writer (carry caps plus the
  per-chunk apply-overrun stop, which runs inside `tally`, not per step).
- Ids deduped before the chunk (a person can repeat on a staff list); a person
  on two feeds the same night is caught by the plan's planned-ids carry.
- Adapter tests pin the exact `fields=` value per endpoint (licence: facts
  only); a filter code read only to pick rows (a job code) is never stored.
- A new enum on a suggestion view (where a person came from) is NB data, not an
  external id; check the view gained nothing else.
- An optional array on a write row validator can be a switch: `[]` (known
  empty) turns the NEO-701 career gate on, absent turns it off. When a feed
  widens a validator with such a field, check the action sends `[]`
  explicitly and a test pins the same-name-veteran case going to the operator.
