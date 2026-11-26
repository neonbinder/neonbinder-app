/**
 * The two parallel-build refusals that mean "not yet" rather than "no" (NEO-645
 * J3, NEO-661). Pure text, so the server build (`parallelChecklistBuild.ts`) and
 * the Set Up runner's client port (`components/SetUp/leaf-build.ts`) read ONE
 * copy and cannot drift: the runner holds a job back when the build refuses
 * with exactly one of these.
 */

/**
 * NEO-645 (J3, Q4), widened by NEO-661 (Jason, 2026-11-24) — the checklist a
 * parallel is built from still has a card that shows pink (any pink item: a name
 * waiting to be linked, a missing autograph format, a team to choose, a title
 * over the limit). A parallel copies its source, so it is built once no card is
 * pink. Checked here, before anything is deleted or fetched.
 */
export const BLOCKED_SOURCE_NOT_TIDY =
  "the checklist it's built from still has cards that need fixing — tidy those up first";

/**
 * NEO-661 (Jason, 2026-11-24: "Yes, wait for lookups") — no card of the
 * checklist is pink, but at least one is still waiting on its team lookup
 * (`isAwaitingTeamLookup`). A parallel copies its source, so it is built once
 * every lookup has answered. Pink wins when both hold (`BLOCKED_SOURCE_NOT_TIDY`).
 */
export const BLOCKED_SOURCE_LOOKING_UP_TEAMS =
  "the checklist it's built from is still looking up teams for its cards — build again once they're in, or set those cards' teams yourself";
