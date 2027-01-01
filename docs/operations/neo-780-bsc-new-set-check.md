# NEO-780 — the nightly BuySportsCards new-set check: flag, owner, first night, reading the log

**Status:** Operations runbook for the nightly new-set check. Written with the
code; run it after the PR is green and merged.
**Related:** [NEO-780](https://linear.app/neonbinder/issue/NEO-780); the same
house pattern as `neo677-mlb-nightly.md` and `neo-771-football-nightly.md`.
**Code:** `apps/web/convex/bscNewSetCheck.ts` (the cron entry, `runNow`, the
chained step), `crons.ts` (daily 12:00 UTC), `setsToBuild.ts` (the live list the
admin screens read), `selectorOptions.ts` `ensureSelectorOptionsAs` (production's
Sync Years, Sync Sets and Sync Variant Types, run for a named owner).

Nothing in this document names a deployment or an account.

---

## 0. What a night does and does not do

For **every year from the admin's oldest year through the current UTC year**
(NEO-1159: the "Oldest year" select on Sets to Build, one value for all sports;
with none saved, the current year only). A year row such as "2026-27" counts as
2026:

- **Sports:** each sport row that carries a BSC id. A sport without one is
  skipped; nothing is matched by name.
- **Years:** the sport's rows for those years with a BSC id. If any year has
  none (no row, or a row with no BSC id), the night runs production's **Sync
  Years** for that sport first, once, so the year can be found and linked.
- **Sets:** production's **Sync Sets** on each of those years, newest first,
  BSC only. A BSC set NB does
  not have becomes an NB set; an NB set with no BSC link is linked when exactly
  one name matches within its brand. Both are Sync Sets' own rules; the night
  adds no matching of its own.
- **Variant types:** production's **Sync Variant Types** on every set that
  carries a BSC id after the sync and did not before it (created or linked
  tonight), and on any BSC-linked set of those years that has no variant-type
  row yet. A set with its variant types already is left alone.
- **Never:** reads SportLots, stores an answer or a queue, deletes or renames an
  NB row, or touches a year outside the range. The before/after set of sets
  lives only in the run (the scheduled steps' args).
- **The range can change mid-night:** the range is set when the night starts,
  and the oldest year is read again before each year's and each set's task, so
  a year the admin has since dropped is skipped (not counted). A year added
  mid-night waits for the next night.
- **One night at a time:** the night holds a lease (one `bscNewSetCheckState`
  row). Every step renews it, and finishing or stopping releases it. While it is
  held, the cron and `runNow` start nothing. A step that dies leaves it to
  expire, 30 minutes after its last renewal.

"Sets to build" (a linked set whose Base's first card has no BSC link) needs
nothing from the night: the admin screens read it live from `setsToBuild`.

## 1. The switches (Convex env, nothing else)

```bash
npx convex env set BSC_NEW_SET_CHECK_OWNER <Clerk user id>   # whose BSC sign-in the night uses
npx convex env set BSC_NEW_SET_CHECK_ENABLED true
npx convex env remove BSC_NEW_SET_CHECK_ENABLED              # off again
```

Add `--prod` for production (Jason runs production commands with `!`).

The cron (daily, 12:00 UTC) is always registered. It returns **before any read or
fetch** unless `BSC_NEW_SET_CHECK_ENABLED` is exactly `true` **and**
`BSC_NEW_SET_CHECK_OWNER` is set. The owner must be a user who has saved a BSC
sign-in in Profile; the night uses that sign-in and that user's BSC call-gate
domain. **Never set the flag on the long-lived dev deployment**: every
worktree deployment copies its env, so it would arm the cron on all of them.

A paused BuySportsCards (`NEONBINDER_PAUSED_PLATFORMS` naming `buysportscards`)
ends the night with one line before anything is read.

Clear or rotate `BSC_NEW_SET_CHECK_OWNER` whenever the owner loses admin or
their BSC account changes: the night acts as that user with no admin check of
its own.

## 2. A hand-run first night

```bash
npx convex run bscNewSetCheck:runNow '{}'
```

Same checks as the cron (flag, owner, BSC not paused, no night already
running) and the same chain. It answers `{ started: true }` once the first step
is scheduled, or `{ started: false, reason: "Another new-set check is
running." }` while one holds the lease; the result is in the logs (section 3). The first night asks Sync Variant Types for every
BSC-linked set of those years that has none yet, so it is the longest one: expect
many steps. `runNow` needs the flag on (section 1), like the cron; read the log
lines below.

## 3. Reading the log

Structured JSON lines, ids and counts only (no names, no labels), found with
`npx convex logs` and filtered on `bsc_new_set_check_`:

| `msg` | Meaning |
|---|---|
| `bsc_new_set_check_skipped` | Not started. `reason` is `paused` (BSC is paused) or `already_running` (another night holds the lease). (Flag off or no owner logs nothing.) |
| `bsc_new_set_check_started` | `oldest`, `newest`, `sports` (the BSC sports to walk). |
| `bsc_new_set_check_step` | A step used its four minutes; `remaining` tasks carried to the next. Counts so far. |
| `bsc_new_set_check_sync_failed` | One production sync answered `error` while the gate was closed and the token present. Counted in `failed`; the night goes on. |
| `bsc_new_set_check_sync_threw` | A sync threw (error name only); handled as a failed sync. |
| `bsc_new_set_check_finished` | The night walked every task. Counts: `sports`, `yearSyncs`, `setSyncs`, `newSets` (created or linked tonight), `variantSyncs`, `failed`, `skipped`. |
| `bsc_new_set_check_stopped` | Ended early. `reason` is `rate_limited`, `no_token`, `paused` or `disabled`; `remaining` is the tasks left, plus the counts. Or `error` with the error's name only: a step threw, the lease was freed, and the next night (or `runNow`) starts again. |
| `bsc_new_set_check_lease_lost` | A step found the lease no longer its own (it expired and a later start took it) and did nothing more. `remaining` and the counts. |

## 4. Rate limits and stopping

`ensureSelectorOptionsAs` folds every failure into `reason: "error"` (and a
generic status row), so the night reads a BSC 429 from where it is recorded: the
BSC **call gate**. BSC's 429, five failures in a row and the gate's own refusal
all leave the breaker open. The night checks the gate before every task and
again after a failed sync; blocked means `stopped` with `rate_limited`. Nothing
is stored: the next night finds the same work by the same live conditions
(sets still without variant types, years still unlinked), so a stopped night
costs nothing but time. The owner's token is read at the start of every step;
a missing one ends the night (`no_token`) and a lost one mid-night is read the
same way after a failed sync. Every stop releases the lease, so a `runNow` can
follow at once.

## 5. Calls per night

- **Steady state:** one Sync Sets (one BSC set-list call for the year) per
  BSC sport and year in the range with a linked row, plus Sync Years only for a
  sport with a year missing (every night, if BSC does not list that year for
  it), plus about one BSC call per set that is new, newly linked or still
  without variant types. A quiet night is about one call per BSC sport and year.
- **First night, and the night after the range is widened:** about one call for
  each linked sport-year (a sport's year row with a BSC id) plus one for each
  BSC-linked set in the range with no variant types yet. The gate's bucket is 60
  calls a minute, so it takes at least (linked sport-years + sets without
  variant types) / 60 minutes, and longer when BSC or the syncs are slow. It is
  chained in four-minute steps. A wide range can run past a day; the lease keeps
  the next night from starting beside it.
- **A wide range writes a lot:** Sync Sets creates an NB set for every BSC set
  in those years that NB does not have, and turning the flag off undoes none of
  it. Widen the range a few years at a time and check the night before going
  further back.
- A BSC-linked set that BSC genuinely lists no variants for stays "without
  variant types" and is asked again each night (one call).

## 6. Rollout

1. Merge with the flag unset: the cron fires at 12:00 UTC and returns at once.
2. After release, set **Oldest year** to 2026 on Sets to Build (NEO-1159).
   Until then only the current year is covered.
3. Set `BSC_NEW_SET_CHECK_OWNER` (a user with a saved BSC sign-in).
4. With Jason's go, set `BSC_NEW_SET_CHECK_ENABLED true` and `runNow`; read the
   log lines.
5. Check the next night: `finished`, small counts.

## 7. When it goes wrong

- **`stopped` / `rate_limited` every night:** BSC is blocking the egress; read
  `bsc_gate_opened` lines. Nothing to fix here; the night resumes on its own.
- **`skipped` / `already_running`:** a night is still going (look for recent
  `step` lines). With none, its last step died: the lease expires within 30
  minutes and the next start takes it.
- **`stopped` / `no_token`:** the owner's BSC sign-in is missing or needs
  re-auth: reconnect it in Profile.
- **`failed` counts every night:** read the `sync_failed` ids; run that Sync by
  hand in the Set Builder to see the operator-facing message.
- **The owner left or lost admin, or their BSC account changed:** clear or
  rotate `BSC_NEW_SET_CHECK_OWNER` (`npx convex env remove` or `set`) at once;
  the night acts as that user with no admin check of its own.
- **Turn it off:** `npx convex env remove BSC_NEW_SET_CHECK_ENABLED`. A night in
  flight ends at its next step. Nothing it wrote is undone; the rows are ordinary
  NB data.
