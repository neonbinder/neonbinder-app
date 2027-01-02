/**
 * NEO-312 — building an insert's parallels from the insert's checklist.
 *
 * ## The model (Jason, 2026-09-28)
 *
 * A parallel's cards are a COPY of its insert's NB cards, each re-linked to the
 * parallel's OWN marketplace card per side. Nothing is stored beyond the
 * checklist rows and their `platformData`: no decisions, no pairings, no
 * review. It is a one-time build, re-runnable as a rebuild.
 *
 *   J1  After an insert's checklist is saved, the client builds its parallels
 *       one at a time, calling `buildParallelChecklist` for each.
 *   J2  A card is copied only if it links on at least one marketplace side;
 *       the rest are left off and reported. (NEO-917: the marketplace's own
 *       cards no source card claims are not left off: each is added as a card
 *       of the parallel, as the add-new build adds them.) NEO-496 (NQ2, Jason): a parallel
 *       with no marketplace ids of its own is built anyway, as an UNLINKED
 *       copy of every card of its source; J2 applies only when a side was
 *       fetched. Refused while its old cards hold a marketplace link, which
 *       the copy would drop (rule 5).
 *   J3  A parallel that already has cards is REBUILT from a fresh copy — the
 *       automatic run included (R1: no confirm, no "empty only").
 *   J4  "Fetch from Marketplaces" on a parallel row runs the same build for
 *       that one parallel.
 *   R2  A rebuilt card that is clearly the old one keeps the old SKU. With
 *       no side fetched (an unlinked copy) "clearly" is the card key alone.
 *   N1  NEO-752 — a parallel a collector owns a card of is never rebuilt
 *       (Jason, 2026-12-07). The build asks every marketplace and adds only
 *       the cards the parallel lacks (`planNewParallelCards`): a copy of a
 *       source card, or a card born from a marketplace row. It deletes,
 *       re-links and renames nothing, and `result.mode` says `addNew`. Live
 *       review, the side plan, the 5,000-card cap and a source that is not
 *       tidy still refuse it.
 *
 * ## What a build does, in order (M2)
 *
 *   1. Judge which sides the PARALLEL can be fetched on, from its own ids only
 *      (`leafGate`, and the chain with the insert row taken out — see
 *      `chainWithoutInsertAncestors`). The insert's ids and every NB name stay
 *      out of every request.
 *   2. Clear the parallel's abandoned review state (candidates, entity-review
 *      rows — transient wizard state a parallel can no longer reach). Then
 *      refuse, touching nothing else, if the parallel is blocked: a card with
 *      scans, a card that is the home of a cross-listing, a review live in
 *      another window, more marketplace sets than one build reads, or a side the parallel
 *      owns that cannot be fetched while its old cards hold links there.
 *   3. Fetch EVERY side. A side that fails blocks the build and nothing changes.
 *   4. Link each insert card per side (`lib/parallelCardLink.ts`, exactly-one on
 *      both ends; the old cards' links break ties) and decide the copies.
 *      The marketplace cards no insert card claims are paired across sides and
 *      drafted as cards born from them (NEO-917; `pairLeftoverAcrossSides`,
 *      `shapeBornCards`: the add-new build's own). Classify every old link
 *      BEFORE anything is deleted.
 *   5. Check the blocks again, then delete the parallel's old cards (pages of
 *      100), then insert the copies (pages of 150), then the born cards.
 *
 * A crash between 5's delete and insert leaves the parallel short; running the
 * build again rebuilds it (risk 1 in the plan, accepted). A block that fires
 * partway through the delete says so, with the count removed.
 *
 * ## Two builds of one parallel at once (no schema)
 *
 * The first insert page requires the parallel to hold NO cards, inside its own
 * transaction; every later page requires the run's first created card to still
 * exist. Whichever run loses that race stops with `BLOCKED_CHANGED_MID_BUILD`.
 *
 * ## What a parallel is built FROM (NEO-321)
 *
 * The same build serves two shapes, told apart by level and the variant
 * type's kind (`resolveBuildSource`; NEO-334: a variant type's title is its
 * kind, `variantTypeKind`):
 *
 *   - a `parallel`-level row is built from its parent INSERT (NEO-312);
 *   - an `insert`-level row under a variantType titled "Parallel" /
 *     "Parallels" (a parallel of the base set) is built from the set's BASE:
 *     the exactly-one sibling variantType titled "Base"
 *     (Jason D1, 2026-10-03).
 *
 * Everything else about the build — the side gate, the link key, the blocks,
 * the copy — is the same for both; "the insert" in older comments below reads
 * as "the source row" for a base parallel.
 *
 * ## Operator-facing words
 *
 * `blockedReason` and every ConvexError here are read by an operator. They are
 * fixed sentences apart from an NB row's own name: no marketplace string, no
 * internal word. The one deliberate exception is `extraOnMarketplace.cards`,
 * see there.
 */

import { ConvexError, v, type Infer } from "convex/values";
import {
  action,
  internalMutation,
  internalQuery,
  query,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { api, internal } from "./_generated/api";
import { liveRun } from "./marketplaceFetchCache";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import {
  MAX_BSC_FAN_OUT,
  chainWithoutInsertAncestors,
  bscFacetValidator,
  missingBscChecklistScope,
  planBscFanOut,
  resolveBscFacetFilters,
  type BscFacet,
} from "./bscFacets";
import {
  leafOwnsSource,
  missingSummary,
  resolvableSides,
  rowHasSideId,
  type ResolvableRow,
} from "./marketplaceResolvability";
import { pausedSides } from "./marketplacePause";
import { idForSlot, slotIds, type PlatformSide } from "./platformSlots";
import { platformSideValidator } from "./selectorSyncStore";
import {
  boundPendingNames,
  checklistOnlyCard,
  clipSourceNumber,
  createCareerTeamFill,
  MAX_CARD_NUMBER_LENGTH,
  printedNumbersDiffer,
  resolveCardSlots,
  resolveChecklistCommaTexts,
  resolveChecklistPlaceTexts,
} from "./selectorOptions";
import { hasAttribute, withNumberedChip } from "./lib/cardAttributes";
import { bornCardPrintRun } from "./features/deriveCardFeatures";
import { checklistClaimsNoTeam } from "../lib/checklists/no-team";
import type { PublishedChecklistStoredRow } from "./lib/publishedChecklistCheck";
import { collapseIdenticalRows } from "./lib/identicalMarketplaceRows";
import { leftoversLeftOutOnSource, readParallelSourceList } from "./lib/parallelSourceList";
import {
  claimedByAny,
  claimedByCards,
  ownSectionNumbers,
  pairSectionWithSource,
  sectionRowsAsCards,
  variationNumbersOf,
  type SectionCard,
} from "./lib/parallelSection";
import {
  bornCardPlayers,
  cardTagTokens,
  copyFeaturesForParallel,
  insertCardRow,
  requireCardSport,
  type CardRowSetContext,
  type NewCardRow,
} from "./cardRowCreate";
import { assessNewCardListing } from "./features/listingInputs";
import {
  assessParallelCopyTitle,
  carriedTitleRest,
  storedTitleFails,
  type ParallelCopyTitle,
} from "./features/carriedTitle";
import {
  listingInputsForStoredCard,
  newStoredCardReadCache,
  teamNameFor,
} from "./storedCardTitle";
import { effectiveCardPlayerDefaults, newSelectorRowCache } from "./cardPlayersBulk";
import {
  defaultTeamOnCardIds,
  noTeamCardVerdict,
  stampNoTeam,
  teamDefaultOf,
} from "./lib/selectorTeams";
import { MAX_CARD_PLAYERS, MAX_CARD_TEAMS, parallelBuildHold } from "./features/cardAttention";
import { inChecklistCapitals, preferCardNumber } from "../lib/cards/card-number";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { picturesSamePlayers, type PicturedPlayers } from "./lib/picturedPlayers";
import {
  CARD_YEAR_TEAM_READS_PER_TRANSACTION,
  createCardYearTeamCache,
  narrowSameNamePlayersByCardYear,
  namesakesForAutoLink,
} from "./players";
import { findSetYearForSelectorOption } from "./lib/selectorAncestry";
import { cardNumberStem, resolveVariationParents } from "../lib/cards/variations";
import type { NameTagSet } from "../lib/cards/staff-code-tokens";
import { listingNamesAPlayer } from "./lib/cardPlayerDefaults";
import {
  bornVariationNumbers,
  heldAsPrinted,
  cardsAcrossSides,
  pairLeftoverAcrossSides,
  planNewParallelCards,
  withholdLeftoverSeenOnACopy,
  type PlannedBorn,
  type RebuildCopyFacts,
} from "./lib/parallelNewCards";
import {
  checklistRowFactsForCards,
  validPrintRun,
  type ChecklistRowFacts,
} from "./lib/variantPrintRun";
import {
  cardKey,
  linkCardsToSide,
  rowAsCard,
  sameWhoFinder,
  type FetchedParallelCard,
  type LinkableNbCard,
  type SideLinkResult,
} from "./lib/parallelCardLink";
import { readNameTagsForAction } from "./lib/nameTagAction";
import type { ListingTeamSplit } from "./features/generateListing";
// NEO-358 — the one card delete (with its collector guard) and the counts.
import { cardIsCollected, collectedCardIds, removeCardRow } from "./cardRowDelete";
import { createCardCountLedger, type CardCountLedger } from "./cardCounts";
import {
  STORED_TEAM_EVIDENCE_PLAYERS_PER_CALL,
  findSportForSelectorOption,
  storedTeamEvidenceFor,
} from "./cardChecklist";
import { resolveCardTeamName } from "./lib/teamRow";
import { effectiveSetLeagueIds, effectiveSplitSeason } from "./lib/selectorLeagues";
import { teamFullName } from "../lib/teams/team-name";
import { titleSplitOfTeam } from "./lib/teamTitleSplit";
import { planCardFill, type StoredTeamEvidence } from "./features/teamFillOnCommit";
import { createSportNoTeamReader } from "./sportTeamless";
import { sourceNumbersValidator } from "./schema";
import type { SourceNumbers } from "./lib/setUp/checklistMatchApply";
import { safeMarketplaceText } from "../lib/marketplace/safe-text";
import { derivedVariantFlags, variantTypeKind } from "./variantRole";
import { baseCountsForParallels } from "./baseForParallels";
import {
  BLOCKED_NOTHING_BUILT,
  BLOCKED_SOURCE_LOOKING_UP_TEAMS,
  BLOCKED_SOURCE_NOT_TIDY,
} from "./lib/parallelBuildRefusals";
// Re-exported: the tests and the build read them from here.
export { BLOCKED_NOTHING_BUILT, BLOCKED_SOURCE_LOOKING_UP_TEAMS, BLOCKED_SOURCE_NOT_TIDY };
import { titleChainFacts } from "./listingShortName";
import { newCardLeagueCache } from "./cardLeague";
import { autoChipsOfCard, newTeamFormsCache } from "./cardAutoChips";
import { newAttributeTagReadCache, tagMapForAttributes } from "./lib/attributeTagStore";
import { newCaptionWordRowsCache } from "./lib/captionWordStore";
import {
  bornCardAttributes,
  deriveOwnLevelFeatures,
  isTeamCardShape,
} from "./features/deriveCardFeatures";
import { withoutParallelOwnedTraitChips } from "./lib/cardAttributes";
import { classifyAdapterError } from "./observability";
import { hasLiveCatalogPhoto } from "./lib/catalogPhotoRows";
import {
  firstMatchInWaves,
  mapBounded,
  settleAll,
} from "./lib/boundedConcurrency";
import { isValidWaitKey } from "./lib/marketplaceWaitWriter";
import {
  failureFromMessage,
  scrubLogText,
  type FetchFailure,
  type FetchFailureKind,
} from "./lib/marketplaceFetchFailure";
import { queuedByField } from "./lib/bscGateKey";

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

/** The most cards an insert (or a parallel being rebuilt) may have. */
export const MAX_INSERT_CARDS_FOR_BUILD = 5000;
/** Parallels listed per insert; more sets `truncated`. */
export const MAX_PARALLELS_PER_INSERT = 500;
/**
 * Copies inserted per transaction. Per copy: one `db.get` of the source, one
 * insert, one SKU patch (none when the old SKU is kept), one player-index
 * insert per player (NEO-313, usually one), plus a variation-parent `db.get`
 * for a variation and the player/team name reads (cached per page). ~150 × 4
 * + names ≈ 750–850 operations, inside the ~900 `CARDS_PER_COMMIT_CHUNK` is
 * calibrated to.
 */
export const INSERT_COPIES_PER_PAGE = 150;
/**
 * NEO-917 — born cards inserted per transaction, far fewer than copies. A born
 * card reads its player's other cards to fill its team, and the queued team
 * lookups (`applyBscTeamResolution`) write one of those every ~0.5 s, so a page
 * that takes longer than that is replayed until its retries run out and the
 * build fails. Measured: 150 cards 1.7 s and 50 cards 0.6 s, both failed; 25
 * cards 0.4 s, 10 cards 0.2 s.
 */
export const BORN_CARDS_PER_PAGE = 10;
/**
 * NEO-528 round 3 — the writes one insert page makes before it hands the rest
 * of its copies back (`processed`), as it does when the read budget runs low.
 * A copy writes its row, its SKU and one index row per player, team and cameo;
 * that is ~4 for a typical copy (150 copies ≈ 600, never stopped early), but a
 * copy carrying a long cameo list ("Player on every card" defaults, or the
 * source's own) writes up to ~45. Kept at the commit chunk's sizing budget.
 */
export const INSERT_PAGE_WRITE_BUDGET = 1200;
/** The most one copy can write: row, SKU, and every player, team and cameo index row. */
const MAX_COPY_WRITES = 2 + MAX_CARD_PLAYERS + MAX_CARD_TEAMS + MAX_CARD_PLAYERS;
/** NEO-556 — the page's one `enqueueBscTeamChecks` schedule, kept inside the budget. */
const LOOKUP_SCHEDULE_WRITES = 1;

/**
 * NEO-556 — whether a copy is born owing its own BSC team lookup: it carries
 * its own BSC link, no team, no "carries no team" ruling, and no FINISHED
 * lookup to copy from its source. The same card `cardChecklist
 * .getForBscTeamCheck` lets the lane ask (`needsCheck`), and the one the
 * checklist counts as "Still looking up teams" (`isAwaitingTeamLookup`), so a
 * copy that reads as waiting is always on the lane.
 *
 * A source whose lookup has been and gone passes that answer on (its stamp,
 * outcome and hint travel with the copy) and is not asked again. One whose
 * lookup has not run YET would otherwise leave the copy waiting forever:
 * nothing else queues a copy. NEO-661: a source still waiting on its lookup
 * now holds the build back (`BLOCKED_SOURCE_LOOKING_UP_TEAMS`), and a
 * hand-added teamless source (no lookup will ever run) is refused as pink, so
 * a source reaches this only when its lookup is queued after the check above,
 * mid-build. Once the lane answers, `applyBscTeamResolution` writes the team,
 * or stamps the parallel's "No Team" when BSC names none.
 */
export function bscTeamLookupOwed(copy: {
  hasBscRef: boolean;
  teamOnCardIds: ReadonlyArray<Id<"teams">> | undefined;
  teamCheckDoneAt: number | undefined;
  teamNoneConfirmedAt: number | undefined;
}): boolean {
  // Truthiness, as `getForBscTeamCheck` reads both stamps.
  return (
    copy.hasBscRef &&
    (copy.teamOnCardIds?.length ?? 0) === 0 &&
    !copy.teamCheckDoneAt &&
    !copy.teamNoneConfirmedAt
  );
}
/**
 * Old cards deleted per transaction. Per card: one cross-listing lookup, one
 * variation-children lookup (plus a patch per child), one player-index lookup
 * plus a delete per index row (NEO-313, usually one), one delete ≈ 500–600.
 */
export const DELETE_CARDS_PER_PAGE = 100;
/**
 * Cards whose blocks are checked per read page: one page read plus one
 * cross-listing lookup per card.
 */
export const BLOCK_CHECK_CARDS_PER_PAGE = 400;
/** SportLots sets one build reads; more BLOCKS (never truncated). */
export const MAX_SL_SETS_PER_BUILD = 10;
/** Cards named per bucket in the result; the counts stay exact. */
export const MAX_LISTED_CARDS = 50;
/**
 * `getParallelsForBuild` is a live subscription over up to 500 parallels, so
 * its block check is budgeted: at most this many cards read and this many
 * cross-listing, collector and stock-photo lookups (NEO-751) across the whole
 * list. Past the budget a parallel's `blocked` is simply left unset — the
 * build itself checks every card.
 */
const LIST_BLOCK_CARD_BUDGET = 4000;
const LIST_BLOCK_LOOKUP_BUDGET = 1000;
const LIST_BLOCK_CARDS_PER_PARALLEL = 200;
/**
 * NEO-756 — the list reads each parallel's per-card lookups in waves of
 * `STORAGE_BATCH_WIDTH`, so a wave may read up to 15 cards past the one the
 * sequential loop stops on. Those reads are never charged to the lookup budget
 * (the answers stay the sequential loop's); this caps them per transaction, in
 * cards (a cross-listing card is 2 index ranges, so at most ~540 extra ranges).
 * Past it the wave width drops to 1, which is the sequential loop.
 */
export const LIST_BLOCK_OVERREAD_BUDGET = 256;
/**
 * NEO-321 (security audit N1) — the read BYTES every bounded read here leaves
 * unread in its transaction's 16 MiB budget, asked of Convex before the read
 * (`ctx.meta.getTransactionMetrics()`), as the NEO-312 holder walks do
 * (`WALK_BYTES_RESERVE`). Past it the list query stops its block scan (the
 * parallels still list; `blocked` is left unset, as past the card budget).
 */
export const READ_BYTES_RESERVE = 4 * 1024 * 1024;
/**
 * NEO-321 (audit N1) — the card loaders page across transactions. Each page is
 * bounded by rows AND bytes (`paginate`'s `maximumBytesRead`), so no single
 * read of a big Base with fat documents can reach the 16 MiB limit.
 */
export const CARD_LOAD_PAGE = 1000;
export const CARD_LOAD_PAGE_BYTES = 4 * 1024 * 1024;
/**
 * NEO-321 (audit N1) — the most card bytes one build reads off its source, or
 * off the parallel it replaces, summed over pages. Past it the build is
 * refused with the too-many-cards sentence, exactly like the 5,000-card cap.
 */
export const MAX_CARD_BYTES_FOR_BUILD = 48 * 1024 * 1024;
/** Bytes per block-check page (`checkParallelBuildBlocksPage`). */
const BLOCK_CHECK_PAGE_BYTES = 4 * 1024 * 1024;
/** Room left in this transaction's read budget for one more read? (audit N1) */
async function roomToRead(ctx: { meta: QueryCtx["meta"] }): Promise<boolean> {
  return (await ctx.meta.getTransactionMetrics()).bytesRead.remaining >= READ_BYTES_RESERVE;
}
/**
 * NEO-752 — the index ranges one card born on an add-new page may read, asked
 * of Convex before each card but the page's first
 * (`ctx.meta.getTransactionMetrics().databaseQueries`). A transaction is capped
 * at 4,096 of them (every `db.get` and every query is one), and NEO-751 crashed
 * production on exactly that. A born card reads for the commit's own rules:
 * each printed name's same-name players and card-year narrowing, each printed
 * team's resolution, then (teamless, no team printed) the stored-card evidence
 * of every player (`storedTeamEvidenceFor`: the tier nodes, up to
 * `TEAM_SUGGESTION_LINKS_PER_PLAYER` cards per player), his career, the No Team
 * reader. Only bytes (`roomToRead`) and the card-year cache were guarded.
 *
 * The number is a measured calibration, as `CARDS_PER_COMMIT_CHUNK` is. The
 * dearest card (`MAX_CARD_PLAYERS` names, each with namesakes and a full window
 * of `TEAM_SUGGESTION_LINKS_PER_PLAYER` stored cards) measured, as a whole page
 * with that one card (setup and closing writes included): 608 ranges when the
 * stored cards answer; 674 when they are no evidence (on a node outside the
 * parallel, its insert and the base) and every player's career is read
 * (a dated stint over the set year plus an undated one); and 1,114 at the
 * career's own read cap (a 24-team career per player, the answers written). The
 * rest of the shapes tried (eight printed teams over 20 ambiguous names) stay
 * under 140, and the tier nodes' set scan adds at most 2 x 64 more (that scan
 * is for teamless cards only, which never spend the 768 team reads and the 136
 * lookup calls below: a card that prints a team name never reaches the career
 * fill); a typical card is ~35. With the 8-namesake window the reserve was 2,000, 886 above that
 * worst card, so a page had used at most 4,096 - 2,000 = 2,096 before a card
 * (NEO-873 makes it per card, below). A page that finds less than the reserve
 * left ends before the card (`processed` points at it, as for the card-year
 * cache) and the next page starts from a fresh transaction. The page's first
 * card never defers, so every page advances, and that card alone costs a
 * fraction of the limit (`parallelChecklistBuild.addNew.test.ts` pins all
 * three).
 *
 * NEO-873 — a card's cost grew, and the reserve is now PER CARD, not one
 * number for every card (`bornCardQueryReserve`). A fixed reserve for the worst
 * card (3,300) would have defeated a page of ordinary cards: most cards name one
 * player, so each is admitted against its own worst case instead, and a page
 * carries about what it did at the old 2,000. The 1,114 above was measured with
 * the old 8-namesake window; it is kept as the "other reads" figure (it still
 * contains that window's own ~3 index reads per name, so the sum below is
 * slightly high, never low). The parts of one card's worst case:
 *
 *  - `BORN_CARD_OTHER_READS` = 1,114 (measured, above).
 *  - `BORN_CARD_LOOKUP_CALLS` = 8 x 17 = 136: a card prints at most
 *    `MAX_CARD_TEAMS` (8) team names, and a franchise lookup
 *    (`findTeamsByFullName(..., 4)`) is 2 index reads plus up to 16 alias-row
 *    `db.get`s (`findTeamsByAlias`, lib/teamRow.ts), which the cache meters as
 *    max(1, rows), so of its up to 18 calls at least 1 is inside the 768 below
 *    and up to 17 are not: up to 17 unmetered calls each.
 *  - the page's team-read allowance still unspent:
 *    max(0, `CARD_YEAR_TEAM_READS_PER_TRANSACTION` (768) - cache.reads). The
 *    narrowing reads every namesake's whole career, 768 team documents for the
 *    WHOLE page however many cards and names, because one name's rules share one
 *    allowance (`NameTeamAllowance`) and a name that does not fit what the
 *    page's 768 has left is deferred (`admitTeamRule`, players.ts). What earlier
 *    cards already spent is counted in `reads`, so it is not reserved twice.
 *  - `BORN_CARD_NAME_CALLS` = 69 for each printed name, every one
 *    `insertOneBorn` reads (the count is not capped): `namesakesForAutoLink` reads up to 3 index
 *    ranges (the name, `playerSports`, `playerAliases`, each 33 rows) plus one
 *    `db.get` per membership row (33) and per alias row (33); stale rows add a
 *    get and no namesake, so both lists can be read in full. The names counted
 *    are the card's printed names exactly as `insertOneBorn` splits them
 *    (`bornPrintedNames`: trimmed, deduped, empties dropped).
 *
 * So a one-name card needs 1,114 + 136 + 768 + 69 = 2,087 left (about the old
 * 2,000), and a 20-name card 1,114 + 136 + 768 + 1,380 = 3,398 (a 25-name card
 * 3,743). A card is
 * admitted only when the transaction's remaining index-range budget is at least
 * its own reserve. Its worst cost is at most that reserve, so with `used` calls
 * spent before it, used + cost <= used + remaining = 4,096: a later card never
 * passes the limit. The first card of a page is never deferred (`processed > 0`), so every
 * page advances, and that card alone is under the limit (3,398 of 4,096 for 20
 * names, setup and closing writes included in the measured part). On real data a card is
 * ~35 calls and the most-shared name in production's reference data needs 35
 * team reads, so a page still carries tens of cards;
 * `parallelChecklistBuild.addNew.test.ts` pins the worst card against an
 * enforced 4,096.
 */
export const BORN_CARD_OTHER_READS = 1114;
/**
 * The franchise lookups' calls the team-read meter does not count: a lookup is
 * 2 index reads + up to 16 alias-row gets (18), metered as max(1, rows), so up
 * to 17 are unmetered; a card makes at most `MAX_CARD_TEAMS` (8) of them.
 */
export const BORN_CARD_LOOKUP_CALLS = MAX_CARD_TEAMS * 17;
/** One printed name's namesake read at its worst: 3 index ranges + 33 membership gets + 33 alias gets. */
export const BORN_CARD_NAME_CALLS = 3 + 33 + 33;
/**
 * The printed names of a born card, as `insertOneBorn` reads them: trimmed,
 * deduped, empties dropped. The one split; `bornCardQueryReserve` counts it.
 */
function bornPrintedNames(players: ReadonlyArray<string>): string[] {
  return Array.from(new Set(players.map((p) => p.trim()).filter(Boolean)));
}
/**
 * The index-range calls one born card may cost, at its worst, given what this
 * page's team-read allowance has already spent (`env.cardYearTeamCache.reads`).
 * See the NEO-873 note above for each part.
 */
export function bornCardQueryReserve(
  born: { players: ReadonlyArray<string> },
  env: { cardYearTeamCache: { reads: number } },
): number {
  const names = bornPrintedNames(born.players).length;
  return (
    BORN_CARD_OTHER_READS +
    BORN_CARD_LOOKUP_CALLS +
    Math.max(0, CARD_YEAR_TEAM_READS_PER_TRANSACTION - env.cardYearTeamCache.reads) +
    BORN_CARD_NAME_CALLS * names
  );
}
/** Room left in this transaction's index-range budget for this born card, at its own worst case? */
async function roomToReadBornCard(
  ctx: { meta: QueryCtx["meta"] },
  born: { players: ReadonlyArray<string> },
  env: { cardYearTeamCache: { reads: number } },
): Promise<boolean> {
  return (
    (await ctx.meta.getTransactionMetrics()).databaseQueries.remaining >=
    bornCardQueryReserve(born, env)
  );
}
/** Bytes per delete page (`deleteParallelCardsPage`). */
const DELETE_PAGE_BYTES = 4 * 1024 * 1024;
/**
 * Review state touched within this window is someone's live session and is
 * left alone (the build blocks instead); anything older is abandoned wizard
 * state and the build clears it.
 */
export const REVIEW_ACTIVE_WINDOW_MS = 15 * 60 * 1000;
/** Review rows read per scan page (one paginate, no per-row reads). */
const REVIEW_SCAN_PAGE = 500;
/** Review rows deleted per transaction (one delete each). */
const REVIEW_CLEAR_PAGE = 400;

// ---------------------------------------------------------------------------
// Operator-facing sentences (DRAFT — Jason signs off). Each reads after
// "Blocked — " on the parallel's own line, so none names the parallel.
// ---------------------------------------------------------------------------

export const BLOCKED_SCANS =
  "some of its cards have scans, and a rebuild would lose them";
export const BLOCKED_CROSS_LISTED =
  "some of its cards also show under another set — take them off there first";
/**
 * Only for a review someone is working in RIGHT NOW (activity within
 * `REVIEW_ACTIVE_WINDOW_MS`). A parallel has no way to start or reach a review
 * any more, so stale review state is cleared by the build instead of blocking
 * it (see `clearStaleReviewState`); a fresh one can only be an old tab.
 */
export const BLOCKED_REVIEW_OPEN =
  "a checklist review is running on it in another window — try again in a few minutes";
/**
 * NEO-496 (NQ2) — an unlinked parallel is copied without links, but not over
 * old cards that hold one: the copy would drop it (rule 5).
 */
export const BLOCKED_UNLINKED_OVER_LINKED_CARDS =
  "its cards have marketplace links this parallel doesn't. Link the parallel in Sync Parallels first.";
/** The no-name fallback of `blockedIdsUnreachable`. */
export const BLOCKED_IDS_UNREACHABLE =
  "link the set above it first, then this one can carry its links.";
// NEO-321 — "the insert" became a neutral phrase: a base parallel is built
// from the Base, not an insert.
// NEO-321 (audit N1) — the two size sentences now cover the byte cap too.
// `BLOCKED_SOURCE_NOT_TIDY` and `BLOCKED_SOURCE_LOOKING_UP_TEAMS` live in
// `lib/parallelBuildRefusals.ts` (the Set Up runner's client reads the same copy).
export const BLOCKED_TOO_MANY_CARDS =
  "the checklist it's built from is bigger than one build can copy (more than 5,000 cards, or too much card data)";
export const BLOCKED_PARALLEL_TOO_MANY_CARDS =
  "it holds more than one rebuild can replace (more than 5,000 cards, or too much card data)";
export const BLOCKED_NOTHING_MATCHED =
  "none of the cards it's built from turned up on its marketplace checklists, so its cards were left as they were";
/** NEO-1107 — the parallel's own checklist decides which cards exist. */
export const BLOCKED_SECTION_UNREAD = "its own checklist couldn't be read — try again";
/** NEO-321 — a base parallel whose set has no variantType titled "Base". */
export const BLOCKED_NO_BASE = "this set has no Base yet";
/** NEO-321 — more than one variantType of the set is titled "Base". */
export const BLOCKED_MANY_BASES =
  "this set has more than one Base, so there's no single checklist to copy";
/**
 * NEO-321 (security audit S2) — the set has more variant types than the Base
 * lookup reads, so "exactly one Base" cannot be known: refused, never guessed.
 */
export const BLOCKED_TOO_MANY_VARIANT_TYPES =
  "this set has more than 200 variant types, so its Base can't be picked out — tidy them up first";
/** The no-name fallback of `blockedSourceHasNoCards`. */
export const BLOCKED_SOURCE_NO_CARDS =
  "the checklist it's built from has no cards yet — save that checklist first";

/**
 * NEO-321 — the row a parallel is built from holds no cards, so there is
 * nothing to copy. Runs before anything is fetched and writes nothing (an
 * insert included). `sourceName` is that NB row's own name.
 */
export function blockedSourceHasNoCards(sourceName?: string): string {
  return sourceName
    ? `${sourceName} has no cards yet — save its checklist first`
    : BLOCKED_SOURCE_NO_CARDS;
}
/**
 * Only when old cards were actually removed before the build stopped, and
 * always sent with that `deletedCount`. Deliberately no instruction and no
 * "cleared": the client's `blockedText` appends ", after N old cards were
 * removed — build it again", so the operator reads the count and the one
 * "build it again" once, on every surface (ledger line and row notice).
 */
export const BLOCKED_CHANGED_MID_BUILD =
  "its cards changed partway through the rebuild";
/**
 * NEO-321 — the same stop with NOTHING removed (a first build, or a source
 * that moved before any old card went): no claim that anything was cleared.
 */
export const BLOCKED_CHANGED_NOTHING_CLEARED =
  "something changed partway through the build — build it again";

/** The changed-mid-build sentence that is true for `deleted` old cards removed. */
export function blockedChangedMidBuild(deleted: number): string {
  return deleted > 0 ? BLOCKED_CHANGED_MID_BUILD : BLOCKED_CHANGED_NOTHING_CLEARED;
}
export const BLOCKED_TOO_MANY_SL_SETS =
  "it has more than 10 SportLots sets linked, which is more than one build reads — unlink the extras first";
export const BLOCKED_TOO_MANY_BSC_SETS =
  "its BSC links add up to more than 10 lookups, which is more than one build reads — unlink the extras first";

/**
 * The short marketplace names operators see. Mirrors `SIDE_LABEL` in
 * `components/SetSelector/selector-sync-feedback.ts`, which a Convex module
 * cannot import.
 */
const SIDE_LABEL: Record<PlatformSide, string> = {
  bsc: "BSC",
  sportlots: "SportLots",
};

/**
 * NEO-321 follow-up (DRAFT copy — Jason signs off) — what went wrong on a
 * side, in the operator's words. Chosen from the failure's KIND only: never a
 * status code, a URL or a marketplace message. A kind with nothing more
 * useful to say keeps the original "didn't answer".
 */
function sideFailedWhat(side: PlatformSide, kind?: FetchFailureKind): string {
  const name = SIDE_LABEL[side];
  switch (kind) {
    case "timeout":
      return `${name} took too long to answer`;
    case "network":
      return `${name} couldn't be reached`;
    case "http_error":
    case "bad_response":
      return `${name} answered with an error`;
    case "signed_out":
      return `${name} signed us out`;
    case "no_sign_in":
      return `we couldn't sign in to ${name}`;
    case "paced":
      // NEO-552: our own call gate held the call back; the marketplace was
      // never asked, so the copy never blames it.
      return `we're pacing our calls to ${name}`;
    default:
      return `${name} didn't answer`;
  }
}

export function blockedSideFailed(
  side: PlatformSide,
  kind?: FetchFailureKind,
): string {
  return `${sideFailedWhat(side, kind)}, so nothing changed — try again in a bit`;
}

/**
 * NEO-387 — a checklist fetch went on without one of its two sides. The
 * operator must not read that side's empty column as "it has no cards".
 */
export function sideMissingFromRun(
  side: PlatformSide,
  kind?: FetchFailureKind,
): string {
  return `${capitalize(sideFailedWhat(side, kind))}, so its cards are missing from this run.`;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A rebuild with a paused side the parallel's old cards hold links on. */
export function blockedSidePaused(side: PlatformSide): string {
  return `${SIDE_LABEL[side]} is paused right now — rebuild once it's back, or its links would drop`;
}

/** Nothing can be fetched because every side the parallel owns is paused. */
export function blockedAllPaused(sides: readonly PlatformSide[]): string {
  const names = sides.map((s) => SIDE_LABEL[s]).join(" and ");
  return sides.length > 1
    ? `${names} are paused right now — build it once they're back`
    : `${names} is paused right now — build it once it's back`;
}

/**
 * A side the parallel owns cannot be asked because a row above it is missing
 * that side's id. `rowName` is that NB row's own name when it could be found.
 */
export function blockedIdsUnreachable(
  rowName?: string,
  side?: PlatformSide,
): string {
  if (!rowName) return BLOCKED_IDS_UNREACHABLE;
  const whose = side ? `its ${SIDE_LABEL[side]} links` : "its marketplace links";
  return `${whose} need ${rowName} linked too — link ${rowName} first`;
}

const NOT_A_PARALLEL =
  "That row isn't a parallel, so there's nothing to build.";
const PARALLEL_GONE =
  "That parallel is gone — it may have just been deleted.";
const NO_INSERT_ABOVE =
  "This parallel doesn't sit under an insert, so there's no checklist to copy.";
/** NEO-673 — the chosen source parallel is not itself built from anything. */
export const NOT_BUILT_IS_THE_SOURCE =
  "This parallel is the one the others copy from, so it saves its own checklist.";

// ---------------------------------------------------------------------------
// Chains and the side plan
// ---------------------------------------------------------------------------

type ChainRow = ResolvableRow & { cardNumberPrefix?: string };

async function loadChain(
  ctx: { db: QueryCtx["db"] },
  leafId: Id<"selectorOptions">,
): Promise<{ chain: ChainRow[]; rows: Array<Doc<"selectorOptions">> }> {
  const chain: ChainRow[] = [];
  const rows: Array<Doc<"selectorOptions">> = [];
  let currentId: Id<"selectorOptions"> | undefined = leafId;
  while (currentId) {
    const row: Doc<"selectorOptions"> | null = await ctx.db.get(currentId);
    if (!row) break;
    rows.unshift(row);
    chain.unshift(chainRowOf(row));
    currentId = row.parentId;
  }
  return { chain, rows };
}

function chainRowOf(row: Doc<"selectorOptions">): ChainRow {
  const prefix = row.metadata?.cardNumberPrefix;
  return {
    level: row.level,
    value: row.value,
    platformData: row.platformData ?? {},
    platformFacets: row.platformFacets,
    ...(prefix ? { cardNumberPrefix: prefix } : {}),
  };
}

/** The deepest `cardNumberPrefix` on the chain, as `fetchCardChecklist` reads it. */
function prefixOf(chain: readonly ChainRow[]): string | undefined {
  let prefix: string | undefined;
  for (const row of chain) if (row.cardNumberPrefix) prefix = row.cardNumberPrefix;
  return prefix;
}

// ---------------------------------------------------------------------------
// The source a parallel is built from (NEO-321)
// ---------------------------------------------------------------------------

/**
 * What kind of row a parallel is copied from. NEO-673: `"chosenParallel"` is a
 * base parallel the operator picked as the source for a set with no Base.
 */
export type BuildSourceKind = "insert" | "base" | "chosenParallel";

const sourceKindValidator = v.union(
  v.literal("insert"),
  v.literal("base"),
  v.literal("chosenParallel"),
);

/**
 * Variant-type rows read under one set when looking for its Base. A set has a
 * handful. Past this many the lookup FAILS CLOSED
 * (`BLOCKED_TOO_MANY_VARIANT_TYPES`): an unread row could be a second Base, so
 * "exactly one" is unknowable (security audit S2).
 */
export const MAX_VARIANT_TYPES_PER_SET = 200;

export type BuildSourceResolution =
  | {
      status: "ok";
      kind: BuildSourceKind;
      source: Doc<"selectorOptions">;
      /** The target's own parent: its insert, or its Parallel variant type. */
      parent: Doc<"selectorOptions">;
    }
  /** Not something this build makes; the caller throws `message`. */
  | { status: "notBuildable"; message: string }
  /** A base parallel whose set has no single Base; nothing is touched. */
  | { status: "blocked"; kind: BuildSourceKind; blockedReason: string };

/**
 * Pure: the Base among a set's variant-type rows, by kind (`variantTypeKind`:
 * the row titled "Base"). The caller passes every variantType under the
 * setName (its own Parallel type included — a row of kind "base" is never
 * "parallel").
 */
export function pickBaseVariantType<R extends { value?: string }>(
  variantTypes: readonly R[],
): { base: R } | { blockedReason: string } {
  const bases = variantTypes.filter((row) => variantTypeKind(row) === "base");
  if (bases.length === 0) return { blockedReason: BLOCKED_NO_BASE };
  if (bases.length > 1) return { blockedReason: BLOCKED_MANY_BASES };
  return { base: bases[0] };
}

/**
 * The row a Parallel variant type's base parallels are copied from: the
 * set's Base (one that counts, NEO-1138 `baseCountsForParallels`), else (NEO-673,
 * only when the set has zero Bases) the insert the
 * operator picked (`parallelSourceId`), re-verified here on every read: the
 * row exists, is an insert and sits directly under this type. Anything else
 * reads as no pick. More than one Base, or too many variant types, stay
 * blocked as before.
 */
export async function sourceOfParallelType(
  ctx: { db: QueryCtx["db"] },
  parallelType: Doc<"selectorOptions">,
): Promise<
  | { source: Doc<"selectorOptions">; kind: "base" | "chosenParallel" }
  | { blockedReason: string }
> {
  const setNameId = parallelType.parentId;
  if (!setNameId) return { blockedReason: BLOCKED_NO_BASE };
  const siblings = await ctx.db
    .query("selectorOptions")
    .withIndex("by_level_and_parent", (q) =>
      q.eq("level", "variantType").eq("parentId", setNameId),
    )
    .take(MAX_VARIANT_TYPES_PER_SET + 1);
  if (siblings.length > MAX_VARIANT_TYPES_PER_SET) {
    return { blockedReason: BLOCKED_TOO_MANY_VARIANT_TYPES };
  }
  const found = pickBaseVariantType(siblings);
  // NEO-1138 — an empty Base with nothing to build from, beside a built parallel, is no Base here.
  if ("base" in found && (await baseCountsForParallels(ctx, found.base, siblings))) {
    return { source: found.base, kind: "base" };
  }
  const blockedReason = "base" in found ? BLOCKED_NO_BASE : found.blockedReason;
  if (blockedReason === BLOCKED_NO_BASE && parallelType.parallelSourceId) {
    const picked = await ctx.db.get(parallelType.parallelSourceId);
    if (
      picked &&
      picked.level === "insert" &&
      picked.parentId === parallelType._id
    ) {
      return { source: picked, kind: "chosenParallel" };
    }
  }
  return { blockedReason };
}

/**
 * The parent's own child order, which is the order its column shows: at most
 * `MAX_PARALLELS_PER_INSERT` of the rows read under it, a row the order does
 * not list last. `getParallelsForBuild` lists its parallels in this order and
 * `parallelSourcePickOf` lists the candidates in it.
 */
export function inParentChildOrder(
  parent: Doc<"selectorOptions">,
  found: Doc<"selectorOptions">[],
): Doc<"selectorOptions">[] {
  const position = new Map<string, number>(
    (parent.children ?? []).map((id, i) => [id, i]),
  );
  return found
    .slice(0, MAX_PARALLELS_PER_INSERT)
    .sort(
      (a, b) =>
        (position.get(a._id) ?? Number.MAX_SAFE_INTEGER) -
        (position.get(b._id) ?? Number.MAX_SAFE_INTEGER),
    );
}

/**
 * NEO-940 — what the Build step reads off `getParallelsForBuild` to show its "which parallel do the
 * others copy from" picker, for the MCP's `set_setup`: the set has no Base and the Parallel type holds
 * rows (`sourcePickable`), and no valid pick is stored yet (`pickOwed`, the Build step's `pickNeeded`
 * and `setUp.go`'s refusal), with the pick when there is one and, while one is owed, the type's
 * parallels in the order the picker lists them. Same source resolution (`sourceOfParallelType`) and
 * same list as the query.
 */
export async function parallelSourcePickOf(
  ctx: { db: QueryCtx["db"] },
  parallelType: Doc<"selectorOptions">,
): Promise<{
  pickable: boolean;
  pickOwed: boolean;
  source: Doc<"selectorOptions"> | undefined;
  options: Doc<"selectorOptions">[];
}> {
  const found = await sourceOfParallelType(ctx, parallelType);
  const noBase =
    "blockedReason" in found
      ? found.blockedReason === BLOCKED_NO_BASE
      : found.kind === "chosenParallel";
  if (!noBase) return { pickable: false, pickOwed: false, source: undefined, options: [] };
  const source = "source" in found ? found.source : undefined;
  // A valid pick is itself one of the type's rows: pickable, nothing owed, and no list to read.
  if (source) return { pickable: true, pickOwed: false, source, options: [] };
  const children = await ctx.db
    .query("selectorOptions")
    .withIndex("by_level_and_parent", (q) =>
      q.eq("level", "insert").eq("parentId", parallelType._id),
    )
    .take(MAX_PARALLELS_PER_INSERT + 1);
  return {
    pickable: children.length > 0,
    pickOwed: children.length > 0,
    source: undefined,
    options: inParentChildOrder(parallelType, children),
  };
}

/**
 * NEO-321 — the row `target`'s cards are copied from, decided by shape and the
 * variant type's kind (its title), never by the target's own `value`:
 *
 *   - a `parallel`-level row → its parent insert (NEO-312);
 *   - an `insert`-level row whose parent variant type is of kind `"parallel"` →
 *     the exactly-one sibling variant type titled "Base"; none, or more
 *     than one, is `blocked`. NEO-673: with none, the insert the operator
 *     picked (`parallelSourceId`) is the source (`"chosenParallel"`), and
 *     that insert itself is `notBuildable`;
 *   - anything else → `notBuildable` (`NOT_A_PARALLEL`).
 *
 * The list query, the build's context read and every insert page call this
 * one function, so they cannot disagree about where a parallel comes from.
 */
export async function resolveBuildSource(
  ctx: { db: QueryCtx["db"] },
  target: Doc<"selectorOptions">,
): Promise<BuildSourceResolution> {
  if (target.level === "parallel") {
    const parent = target.parentId ? await ctx.db.get(target.parentId) : null;
    if (!parent || parent.level !== "insert") {
      return { status: "notBuildable", message: NO_INSERT_ABOVE };
    }
    return { status: "ok", kind: "insert", source: parent, parent };
  }
  if (target.level === "insert") {
    const parent = target.parentId ? await ctx.db.get(target.parentId) : null;
    if (
      parent &&
      parent.level === "variantType" &&
      variantTypeKind(parent) === "parallel"
    ) {
      const found = await sourceOfParallelType(ctx, parent);
      if ("blockedReason" in found) {
        return { status: "blocked", kind: "base", blockedReason: found.blockedReason };
      }
      // NEO-673 — the chosen source is not built from anything.
      if (found.kind === "chosenParallel" && found.source._id === target._id) {
        return { status: "notBuildable", message: NOT_BUILT_IS_THE_SOURCE };
      }
      return { status: "ok", kind: found.kind, source: found.source, parent };
    }
  }
  return { status: "notBuildable", message: NOT_A_PARALLEL };
}

/**
 * Risk 2 (NEO-321) — the features snapshot a copy starts from, with a WRONG
 * `cardType` replaced by the one the target's position gives.
 *
 * A base parallel written before NEO-291 derived its flags was born with
 * `cardType: "Insert"` (the level-only reading of an `insert`-level row), and
 * `copyFeaturesForParallel` lets the target's snapshot win on `cardType`, so
 * every copy would be listed as an insert. The value is recomputed from the
 * row's level and its parent variant type's kind (`derivedVariantFlags`).
 *
 * Only a value that IS the flagless level reading and differs from the flag
 * reading is replaced: an absent `cardType` stays absent, and a parallel-level
 * row (always "Parallel" by level) is never changed.
 */
export function snapshotForCopies(
  target: Pick<Doc<"selectorOptions">, "level" | "value" | "features">,
  parent: Pick<Doc<"selectorOptions">, "value"> | null,
): Record<string, string> | undefined {
  const snapshot = target.features;
  const stored = snapshot?.cardType;
  if (!snapshot || stored === undefined) return snapshot;
  const flags = derivedVariantFlags(target.level, parent);
  const byFlags = deriveOwnLevelFeatures(target.level, target.value, flags).cardType;
  const byLevelOnly = deriveOwnLevelFeatures(target.level, target.value).cardType;
  if (byFlags === undefined || stored === byFlags || stored !== byLevelOnly) {
    return snapshot;
  }
  return { ...snapshot, cardType: byFlags };
}

const SIDES: readonly PlatformSide[] = ["bsc", "sportlots"];

export type ParallelSidePlan = {
  /** Per side: the parallel holds a source id of its own there. */
  owned: Record<PlatformSide, boolean>;
  /** Per side: this build will ask it (ids complete, not paused). */
  fetch: Record<PlatformSide, boolean>;
  /** Per side: ids complete, and only the operator's pause stops it. */
  paused: Record<PlatformSide, boolean>;
  /** Log-safe (`missingSummary`) — never shown to an operator. */
  missing: Record<PlatformSide, string>;
  /**
   * Per side the parallel OWNS but cannot be asked for want of an ancestor
   * id: the NB name of the first row missing it, for the operator's sentence.
   */
  unreachableRow: Partial<Record<PlatformSide, string>>;
  bscFilters: Record<string, string[]>;
  bscSourceFacet?: BscFacet;
  /** BSC would need more requests than one build sends (`MAX_BSC_FAN_OUT`). */
  bscOverCap: boolean;
  /** The parallel's OWN SportLots set ids, in slot order — never truncated. */
  slIds: string[];
  /** More SportLots sets than one build reads (`MAX_SL_SETS_PER_BUILD`). */
  slOverCap: boolean;
};

/** Which NB level supplies each required BSC checklist facet. */
const BSC_FACET_LEVEL: Record<string, string> = {
  sport: "sport",
  year: "year",
  setName: "setName",
  variant: "variantType",
};

/**
 * Which sides a parallel is built from, and with what. Pure; shared by the
 * list query and the build, both with the deployment's pause (NEO-496), so
 * what the list says and what the build does come from one function.
 *
 * The chain is judged AND queried with its insert row taken out, and the
 * checklist gate runs with `leafGate`: only the parallel's own ids scope a
 * request, and a side it holds none on is skipped.
 */
export function planParallelSides(
  chain: readonly ResolvableRow[],
  paused?: ReadonlySet<PlatformSide>,
): ParallelSidePlan {
  const leaf = chain[chain.length - 1];
  const judged = chainWithoutInsertAncestors(chain);
  const resolution = resolvableSides(judged, {
    bscScope: "checklist",
    leafGate: true,
    ...(paused ? { paused } : {}),
  });
  const plan = resolveBscFacetFilters(judged);
  const owned = {
    bsc: !!leaf && leafOwnsSource(leaf, "bsc"),
    sportlots: !!leaf && leafOwnsSource(leaf, "sportlots"),
  };

  // The row an operator has to link for an owned side to become reachable.
  const unreachableRow: Partial<Record<PlatformSide, string>> = {};
  const nameAt = (level: string): string | undefined =>
    judged.find((row) => row.level === level)?.value;
  if (owned.bsc && !resolution.bsc.resolvable && !resolution.bsc.paused) {
    const facet = missingBscChecklistScope(plan.filters)[0];
    const name = facet ? nameAt(BSC_FACET_LEVEL[facet] ?? "") : undefined;
    if (name) unreachableRow.bsc = name;
  }
  if (
    owned.sportlots &&
    !resolution.sportlots.resolvable &&
    !resolution.sportlots.paused
  ) {
    const row = judged.find(
      (r) =>
        (r.level === "sport" || r.level === "year") &&
        !rowHasSideId(r, "sportlots"),
    );
    if (row?.value) unreachableRow.sportlots = row.value;
  }

  const slIds = leaf ? slotIds(leaf, "sportlots") : [];
  return {
    owned,
    fetch: {
      bsc: resolution.bsc.resolvable,
      sportlots: resolution.sportlots.resolvable,
    },
    paused: {
      bsc: resolution.bsc.paused,
      sportlots: resolution.sportlots.paused,
    },
    missing: {
      bsc: missingSummary(resolution.bsc),
      sportlots: missingSummary(resolution.sportlots),
    },
    unreachableRow,
    bscFilters: plan.filters,
    ...(plan.sourceFacet ? { bscSourceFacet: plan.sourceFacet } : {}),
    bscOverCap: planBscFanOut(plan.filters, MAX_BSC_FAN_OUT).capped,
    slIds,
    slOverCap: slIds.length > MAX_SL_SETS_PER_BUILD,
  };
}

// ---------------------------------------------------------------------------
// Blocks the side plan decides — one set of rules for the list and the build
// ---------------------------------------------------------------------------

/** The side-plan fields the block rules read. */
export type SidePlanForBlocks = Pick<
  ParallelSidePlan,
  "owned" | "fetch" | "paused" | "unreachableRow" | "slOverCap" | "bscOverCap"
>;

/**
 * NEO-496 — what the side plan alone refuses, before any card is read: every
 * side the parallel owns is paused or out of reach (a parallel that owns no
 * id on either side is an unlinked copy and is NOT refused here — rule 6),
 * or it links more sets than one build reads.
 *
 * The build runs this first; `getParallelsForBuild` runs the SAME function
 * on the same plan (pause included), so the panel's "blocked" is the build's.
 */
export function sidePlanBlockReason(plan: SidePlanForBlocks): string | undefined {
  const fetchesAny = SIDES.some((side) => plan.fetch[side]);
  const ownsAny = SIDES.some((side) => plan.owned[side]);
  if (!fetchesAny && ownsAny) {
    const pausedOwned = SIDES.filter((side) => plan.owned[side] && plan.paused[side]);
    if (pausedOwned.length > 0) return blockedAllPaused(pausedOwned);
    const ownedSides = SIDES.filter((side) => plan.owned[side]);
    const side = ownedSides.find((s) => plan.unreachableRow[s]);
    return side
      ? blockedIdsUnreachable(
          plan.unreachableRow[side],
          ownedSides.length === 1 ? side : undefined,
        )
      : BLOCKED_IDS_UNREACHABLE;
  }
  // Security 6 — more sets than one build reads is refused, never truncated:
  // a truncated fetch would call every card of the unread sets unlisted.
  if (plan.owned.sportlots && plan.slOverCap) return BLOCKED_TOO_MANY_SL_SETS;
  if (plan.fetch.bsc && plan.bscOverCap) return BLOCKED_TOO_MANY_BSC_SETS;
  return undefined;
}

/**
 * NEO-496 — what the parallel's OLD cards' links refuse, given which sides
 * any old card holds a link on. Pure; the build passes what it read off every
 * old card, the list what it read off its bounded sample.
 *
 *   - NQ2: an unlinked copy (nothing fetched) never replaces linked cards —
 *     the copy would drop the links (rule 5).
 *   - Security 1: a side the parallel owns but this build cannot ask (paused,
 *     or ids out of reach) while old cards hold links there.
 */
export function oldLinksBlockReason(
  plan: SidePlanForBlocks,
  oldLinked: Readonly<Record<PlatformSide, boolean>>,
): string | undefined {
  const fetchesAny = SIDES.some((side) => plan.fetch[side]);
  if (!fetchesAny && SIDES.some((side) => oldLinked[side])) {
    return BLOCKED_UNLINKED_OVER_LINKED_CARDS;
  }
  for (const side of SIDES) {
    if (!plan.owned[side] || plan.fetch[side] || !oldLinked[side]) continue;
    return plan.paused[side]
      ? blockedSidePaused(side)
      : blockedIdsUnreachable(plan.unreachableRow[side], side);
  }
  return undefined;
}

/** Which sides any of these cards holds a marketplace link on. */
function linkedSidesOf(
  cards: ReadonlyArray<Pick<Doc<"cardChecklist">, "platformData">>,
): Record<PlatformSide, boolean> {
  return {
    bsc: cards.some((card) => !!card.platformData?.bsc?.ref),
    sportlots: cards.some((card) => !!card.platformData?.sportlots?.ref),
  };
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

async function reviewStagedOn(
  ctx: { db: QueryCtx["db"] },
  selectorOptionId: Id<"selectorOptions">,
): Promise<boolean> {
  const candidate = await ctx.db
    .query("checklistCandidates")
    .withIndex("by_selector_option_and_user", (q) =>
      q.eq("selectorOptionId", selectorOptionId),
    )
    .first();
  return candidate !== null;
}

/**
 * The list's cheap early warning: the first staged row, judged for freshness.
 * Approximate on purpose (one read); the build scans every row before it
 * clears anything.
 */
async function reviewLooksLive(
  ctx: { db: QueryCtx["db"] },
  selectorOptionId: Id<"selectorOptions">,
  cutoff: number,
): Promise<boolean> {
  const candidate = await ctx.db
    .query("checklistCandidates")
    .withIndex("by_selector_option_and_user", (q) =>
      q.eq("selectorOptionId", selectorOptionId),
    )
    .first();
  return candidate !== null && candidate._creationTime >= cutoff;
}

/**
 * A card holding photos an operator put there: the legacy scans
 * (`imageUrls`), or (NEO-381) a live stock photo. One indexed read for the
 * second.
 */
async function hasScans(ctx: { db: QueryCtx["db"] }, card: Doc<"cardChecklist">): Promise<boolean> {
  if (card.imageUrls?.front || card.imageUrls?.back) return true;
  return await hasLiveCatalogPhoto(ctx, card._id);
}

/**
 * The list's stock-photo check (NEO-751): a live stock photo on any of `cards`,
 * looking at no more than `budget` of them, in order. `looked` is how many
 * lookups it spent, for the caller's lookup budget.
 *
 * NEO-756: same reads, batched. The lookups run in waves; `looked` is still
 * what the one-at-a-time loop spends (the first photo at index i spends i + 1),
 * and `overread` is the reads a wave made past it, for the caller's cap.
 */
async function livePhotoWithinBudget(
  ctx: { db: QueryCtx["db"] },
  cards: ReadonlyArray<Doc<"cardChecklist">>,
  budget: number,
  overread: number,
): Promise<{ found: boolean; looked: number; overread: number }> {
  const within = cards.slice(0, Math.max(0, budget));
  const hit = await firstMatchInWaves(
    within,
    (card) => hasLiveCatalogPhoto(ctx, card._id),
    { overread },
  );
  return { found: hit.index >= 0, looked: hit.looked, overread: hit.overread };
}

async function isCrossListingHome(
  ctx: { db: QueryCtx["db"] },
  cardId: Id<"cardChecklist">,
): Promise<boolean> {
  const link = await ctx.db
    .query("cardCrossListings")
    .withIndex("by_card", (q) => q.eq("cardChecklistId", cardId))
    .first();
  return link !== null;
}

// ---------------------------------------------------------------------------
// The link key, read off a stored card
// ---------------------------------------------------------------------------

/**
 * The printed names on a card, as the link key reads them: the resolved ones'
 * printed spellings, then any still waiting on review. Also what an insert
 * page compares to tell whether its source card changed mid-build.
 */
function namesOnCardOf(row: Doc<"cardChecklist">): string[] {
  return [
    ...(row.playerLinks ?? []).map((l) => l.nameOnCard),
    ...(row.pendingPlayerNames ?? []),
  ];
}

/**
 * A stored card reduced to what the link key reads. Exported (NEO-325) so the
 * Base match probe reads a Base card's names, team-card flag and variation
 * flag exactly as the build does.
 */
export function linkableOf(row: Doc<"cardChecklist">) {
  const namesOnCard = namesOnCardOf(row);
  return {
    _id: row._id,
    cardNumber: row.cardNumber,
    cardName: row.cardName,
    namesOnCard,
    isTeamCard: isTeamCardShape({
      players: [...namesOnCard, ...(row.playerIds ?? [])],
      teams: [...(row.teamOnCardIds ?? []), ...(row.pendingTeamNames ?? [])],
    }),
    isVariation: !!row.variationOfCardId || !!row.cardVariation?.trim(),
    ...(row.cardVariation ? { cardVariation: row.cardVariation } : {}),
  };
}

/**
 * The string a result list names a card by: `#12 Player Name`, then the
 * variation's name when the card has one (`#38b Player Name, Etch
 * Variation`), so two cards sharing a number or a name read apart. NB cards
 * and marketplace rows both. The number and name come first, so
 * `safeMarketplaceText`'s cut takes the variation's end before them.
 */
function cardLabel(card: { cardNumber: string; cardName: string; cardVariation?: string }): string {
  const variation = card.cardVariation?.trim();
  return `#${card.cardNumber} ${card.cardName}${variation ? `, ${variation}` : ""}`;
}

// ---------------------------------------------------------------------------
// The list the client builds from
// ---------------------------------------------------------------------------

/**
 * The parallels built from one source, with what the build needs to show
 * before it runs. A live subscription: a missing row, or one that is neither
 * an insert nor a Parallel variant type, answers an empty list (no `source`)
 * rather than throwing, so a row deleted under an open panel does not turn it
 * into an error boundary.
 *
 * `sourceId` is the row the client stands on — the parent of the parallels:
 *
 *   - an `insert` row → its `parallel`-level children, built from the insert;
 *   - a variantType of kind `"parallel"` (its title) → its `insert`-level
 *     children (the base parallels), built from the set's Base. No single
 *     Base → `source` is absent and `sourceBlocked` says why; the parallels
 *     are still listed.
 *
 * Every listed row resolves (`resolveBuildSource`) to the returned `source`.
 * `source.hasCards` reads one card (`.first()`).
 *
 * NEO-496 — every parallel is judged as the build judges it: the side plan
 * comes from `planParallelSides` WITH the deployment's pause, `owned` is the
 * sides the parallel holds ids on, `sides` the sides a build would ask right
 * now, and `blocked` runs the build's own rules (`sidePlanBlockReason`, the
 * review/scan/cross-listing/collector checks, then `oldLinksBlockReason`) in
 * the build's order. The card checks read a bounded sample; the build
 * re-checks every card, so a sample can only miss a block, never invent one.
 *
 * `insertId` is the pre-NEO-321 name of `sourceId`, kept so a client built
 * before it keeps working through the Convex-before-SPA deploy window. Remove
 * once that release is out.
 */
export const getParallelsForBuild = query({
  args: {
    sourceId: v.optional(v.id("selectorOptions")),
    /** @deprecated NEO-321 — use `sourceId`. */
    insertId: v.optional(v.id("selectorOptions")),
  },
  returns: v.object({
    source: v.optional(
      v.object({
        id: v.id("selectorOptions"),
        value: v.string(),
        kind: sourceKindValidator,
        hasCards: v.boolean(),
        /**
         * NEO-673 — only for a chosen parallel: where it sits among the
         * parallels in the type's child order (the list leaves it out, so the
         * picker slots it back at this index).
         */
        position: v.optional(v.number()),
      }),
    ),
    /** Why there is no `source` for a Parallel variant type (no single Base). */
    sourceBlocked: v.optional(v.string()),
    /**
     * NEO-673 — the operator may pick (or change) the parallel the others
     * copy from: the set has zero Bases and the type holds base parallels.
     * Always false for an insert and for a set that has a Base.
     */
    sourcePickable: v.boolean(),
    parallels: v.array(
      v.object({
        _id: v.id("selectorOptions"),
        value: v.string(),
        /** Sides the parallel itself holds a source id on (never inherited). */
        owned: v.object({ bsc: v.boolean(), sportlots: v.boolean() }),
        /** Sides a build would ask right now (ids complete, not paused). */
        sides: v.object({ bsc: v.boolean(), sportlots: v.boolean() }),
        hasCards: v.boolean(),
        blocked: v.optional(v.string()),
        /**
         * NEO-752 — a collector owns a copy of one of its cards, so a build
         * never replaces them: it adds only the cards the marketplaces list
         * that the parallel lacks. Sent in place of `blocked`.
         */
        addOnly: v.optional(v.boolean()),
      }),
    ),
    truncated: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const parentId = args.sourceId ?? args.insertId;
    const parent = parentId ? await ctx.db.get(parentId) : null;
    if (!parentId || !parent) {
      return { parallels: [], truncated: false, sourcePickable: false };
    }

    // Which children are the parallels, and which row they are built from —
    // by level and kind only (the same rules as `resolveBuildSource`).
    let childLevel: "parallel" | "insert";
    let source: Doc<"selectorOptions"> | undefined;
    let sourceKind: BuildSourceKind;
    let sourceBlocked: string | undefined;
    // NEO-673 — the set has zero Bases (the pick may be made or changed).
    let noBase = false;
    if (parent.level === "insert") {
      childLevel = "parallel";
      source = parent;
      sourceKind = "insert";
    } else if (
      parent.level === "variantType" &&
      variantTypeKind(parent) === "parallel"
    ) {
      childLevel = "insert";
      sourceKind = "base";
      const found = await sourceOfParallelType(ctx, parent);
      if ("blockedReason" in found) {
        sourceBlocked = found.blockedReason;
        noBase = found.blockedReason === BLOCKED_NO_BASE;
      } else {
        source = found.source;
        sourceKind = found.kind;
        noBase = found.kind === "chosenParallel";
      }
    } else {
      return { parallels: [], truncated: false, sourcePickable: false };
    }
    const sourceRowId = source?._id;
    const sourceHasCards = sourceRowId
      ? (await ctx.db
          .query("cardChecklist")
          .withIndex("by_selector_option", (q) =>
            q.eq("selectorOptionId", sourceRowId),
          )
          .first()) !== null
      : false;
    const { chain: parentChain } = await loadChain(ctx, parentId);

    const found = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) =>
        q.eq("level", childLevel).eq("parentId", parentId),
      )
      .take(MAX_PARALLELS_PER_INSERT + 1);
    const truncated = found.length > MAX_PARALLELS_PER_INSERT;
    const inChildOrder = inParentChildOrder(parent, found);
    // NEO-673 — a chosen source is not among the parallels built from it, but
    // the picker lists it where it sits in the child order.
    const sourcePosition =
      sourceKind === "chosenParallel"
        ? inChildOrder.findIndex((row) => row._id === sourceRowId)
        : -1;
    const parallels = inChildOrder.filter(
      (row) => !(sourceKind === "chosenParallel" && row._id === sourceRowId),
    );

    let cardBudget = LIST_BLOCK_CARD_BUDGET;
    let lookupBudget = LIST_BLOCK_LOOKUP_BUDGET;
    let overreadLeft = LIST_BLOCK_OVERREAD_BUDGET;
    // NEO-496 — the build plans with the pause; so does the list.
    const paused = pausedSides();
    const out = [];
    for (const parallel of parallels) {
      const plan = planParallelSides([...parentChain, chainRowOf(parallel)], paused);
      // The build stops on the side plan before it reads a card; so does
      // this, past the one card `hasCards` needs.
      const planBlock = sidePlanBlockReason(plan);
      // NEO-321 (audit N1) — past the read-byte reserve the scan stops: one
      // card is still read per parallel, for `hasCards`, and `blocked` is
      // judged on it alone (the build re-checks every card).
      const room = await roomToRead(ctx);
      const take =
        room && !planBlock
          ? Math.max(1, Math.min(LIST_BLOCK_CARDS_PER_PARALLEL, cardBudget))
          : 1;
      // NEO-756: same reads, batched. The card sample and the live-review
      // check are both decided before either answer is needed, so they go to
      // storage together. The review is read only when there is no plan block,
      // as before.
      const [cards, reviewLive] = await settleAll<
        [Doc<"cardChecklist">[], boolean]
      >([
        ctx.db
          .query("cardChecklist")
          .withIndex("by_selector_option", (q) =>
            q.eq("selectorOptionId", parallel._id),
          )
          .take(take),
        planBlock
          ? Promise.resolve(false)
          : reviewLooksLive(ctx, parallel._id, Date.now() - REVIEW_ACTIVE_WINDOW_MS),
      ]);
      cardBudget -= cards.length;

      // The build's order: side plan, live review, scans, cross-listing and
      // collectors, then the old cards' links.
      //
      // NEO-752 — a collected card does not block: the build then only adds
      // the cards the parallel is missing (`addOnly`), so a scan or a
      // cross-listing beside it does not block either. Live review and the
      // side plan still do.
      let blocked: string | undefined = planBlock;
      let addOnly = false;
      if (blocked) {
        // Refused on the plan alone, as the build refuses it.
      } else if (reviewLive) {
        blocked = BLOCKED_REVIEW_OPEN;
      } else {
        // The legacy scans (`imageUrls`) are on the card already: no read, so
        // every sampled card is judged. The stock-photo lookup (NEO-381) is one
        // indexed read per card, so each one spends the same lookup budget as
        // the cross-listing and collector checks below (NEO-751).
        let scanned = cards.some((card) => card.imageUrls?.front || card.imageUrls?.back);
        if (!scanned && room) {
          const photos = await livePhotoWithinBudget(
            ctx,
            cards,
            lookupBudget,
            overreadLeft,
          );
          lookupBudget -= photos.looked;
          overreadLeft -= photos.overread;
          scanned = photos.found;
        }
        // The cross-listing and collector checks (NEO-358, NEO-751), in waves.
        // The one-at-a-time loop looks at cards in order until the lookup
        // budget runs out or a card is collected (that card included), each
        // look spending one lookup. A collected card makes the parallel
        // `addOnly`, which beats `crossListed`, so a cross-listing only counts
        // when no card is collected, and then every looked-at card was read.
        let crossListed = false;
        const lookable = cards.slice(0, room ? Math.max(0, lookupBudget) : 0);
        const collectedAt = await firstMatchInWaves(
          lookable,
          async (card) => {
            const [cross, collected] = await settleAll<[boolean, boolean]>([
              crossListed ? Promise.resolve(false) : isCrossListingHome(ctx, card._id),
              cardIsCollected(ctx, card._id),
            ]);
            if (cross) crossListed = true;
            return collected;
          },
          { overread: overreadLeft },
        );
        lookupBudget -= collectedAt.looked;
        overreadLeft -= collectedAt.overread;
        addOnly = collectedAt.index >= 0;
        if (!addOnly) {
          if (scanned) blocked = BLOCKED_SCANS;
          else if (crossListed) blocked = BLOCKED_CROSS_LISTED;
        }
      }
      // NEO-496 — an unlinked copy over linked cards, and a side the build
      // can't ask while old cards hold links there (Security 1). Read off the
      // cards already sampled: no extra read. A build that only adds new cards
      // drops no link, so it asks neither (NEO-752).
      if (!blocked && !addOnly) {
        blocked = oldLinksBlockReason(plan, linkedSidesOf(cards));
      }

      out.push({
        _id: parallel._id,
        value: parallel.value,
        owned: { bsc: plan.owned.bsc, sportlots: plan.owned.sportlots },
        sides: { bsc: plan.fetch.bsc, sportlots: plan.fetch.sportlots },
        hasCards: cards.length > 0,
        ...(blocked ? { blocked } : {}),
        ...(addOnly ? { addOnly: true } : {}),
      });
    }
    return {
      ...(source
        ? {
            source: {
              id: source._id,
              value: source.value,
              kind: sourceKind,
              hasCards: sourceHasCards,
              ...(sourcePosition >= 0 ? { position: sourcePosition } : {}),
            },
          }
        : {}),
      ...(sourceBlocked ? { sourceBlocked } : {}),
      sourcePickable: noBase && found.length > 0,
      parallels: out,
      truncated,
    };
  },
});

/** Cards `getParallelBuildMode` looks at (and so the most by-card reads it makes). */
export const PARALLEL_MODE_CARDS = 200;

/**
 * NEO-752 — does a build of this parallel only look for new cards? True when a
 * collector owns a copy of one of its cards (production's own collected block,
 * `cardIsCollected`), which is what the build decides on and what
 * `getParallelsForBuild` reports as `addOnly`. A live subscription for one open
 * row's button, so it reads a bounded sample only: at most `PARALLEL_MODE_CARDS`
 * cards and one indexed read for each. The build re-checks every card, so the
 * server decides, whatever the button said.
 */
export const getParallelBuildMode = query({
  args: { parallelId: v.id("selectorOptions") },
  returns: v.object({ addOnly: v.boolean() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    // Bounded by bytes as well as rows, as the card loaders are.
    const { page: cards } = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) =>
        q.eq("selectorOptionId", args.parallelId),
      )
      .paginate({
        numItems: PARALLEL_MODE_CARDS,
        cursor: null,
        maximumBytesRead: BLOCK_CHECK_PAGE_BYTES,
      });
    // NEO-756: same reads, batched. True at the first collected card, as the
    // one-at-a-time loop answers; a wave may read past it.
    const collected = await firstMatchInWaves(
      cards,
      (card) => cardIsCollected(ctx, card._id),
      { overread: LIST_BLOCK_OVERREAD_BUDGET },
    );
    return { addOnly: collected.index >= 0 };
  },
});

/**
 * NEO-933 — the most cards one read of `countParallelCardsSince` looks at. The
 * query re-runs on every page the build saves (and when a background team
 * lookup writes to a card it read), so the client counts a parallel in windows
 * this size and only ever subscribes to the last one: the build's own saves
 * read a card ~3 times at 10 a page (`BORN_CARDS_PER_PAGE`) and once at 150,
 * whatever the parallel's size.
 */
export const PARALLEL_COUNT_WINDOW = 50;

/**
 * NEO-933 — where a build's running count starts: the `_creationTime` of the
 * parallel's newest card before the build, or 0 when it holds none. Counting
 * only what comes after it leaves out the cards a rebuild is about to replace
 * and the ones an add-only build leaves alone. Read once per build, one card.
 */
export const getParallelCountStart = query({
  args: { parallelId: v.id("selectorOptions") },
  returns: v.object({ after: v.number() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const newest = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) =>
        q.eq("selectorOptionId", args.parallelId),
      )
      .order("desc")
      .first();
    return { after: newest?._creationTime ?? 0 };
  },
});

/**
 * NEO-933 — how many cards the parallel gained after `after`, read off the
 * cards themselves and at most `PARALLEL_COUNT_WINDOW` of them. A full window
 * says where the next one starts (`next`); the caller adds it up and asks
 * again from there. `.take`, not `.paginate`: a subscribed page grows past its
 * size as rows arrive, and this one must not.
 */
export const countParallelCardsSince = query({
  args: { parallelId: v.id("selectorOptions"), after: v.number() },
  returns: v.object({
    count: v.number(),
    next: v.union(v.number(), v.null()),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const cards = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) =>
        q.eq("selectorOptionId", args.parallelId).gt("_creationTime", args.after),
      )
      .take(PARALLEL_COUNT_WINDOW);
    return {
      count: cards.length,
      next:
        cards.length === PARALLEL_COUNT_WINDOW
          ? cards[cards.length - 1]._creationTime
          : null,
    };
  },
});

// ---------------------------------------------------------------------------
// Internal reads for the action
// ---------------------------------------------------------------------------

const sideFlagsValidator = v.object({
  bsc: v.boolean(),
  sportlots: v.boolean(),
});

const sideCountsValidator = v.object({
  bsc: v.number(),
  sportlots: v.number(),
});

const sideCardListsValidator = v.object({
  bsc: v.array(v.string()),
  sportlots: v.array(v.string()),
});

/**
 * What one build needs to know before it asks anything: where the target is
 * built from (`resolveBuildSource`), the side plan, both prefixes and whether
 * the source holds any card. A base parallel whose set has no single Base
 * answers `{ blockedReason, sourceKind }` and nothing else.
 */
export const loadParallelBuildContext = internalQuery({
  args: { parallelId: v.id("selectorOptions") },
  returns: v.union(
    v.object({ blockedReason: v.string(), sourceKind: sourceKindValidator }),
    v.object({
      sourceId: v.id("selectorOptions"),
      sourceKind: sourceKindValidator,
      sourceValue: v.string(),
      /** One `.first()` read: does the source hold any card at all. */
      sourceHasCards: v.boolean(),
      owned: sideFlagsValidator,
      fetch: sideFlagsValidator,
      paused: sideFlagsValidator,
      missing: v.object({ bsc: v.string(), sportlots: v.string() }),
      unreachableRow: v.object({
        bsc: v.optional(v.string()),
        sportlots: v.optional(v.string()),
      }),
      bscFilters: v.record(v.string(), v.array(v.string())),
      bscSourceFacet: v.optional(bscFacetValidator),
      bscOverCap: v.boolean(),
      slIds: v.array(v.string()),
      slOverCap: v.boolean(),
      /**
       * NEO-681 — the parallel's `setName` row: the set whose Set Up run caches
       * the BSC request. Absent when the chain has none.
       */
      cacheSetId: v.optional(v.id("selectorOptions")),
      /** NEO-1107 — the request the SOURCE's own checklist fetch makes. */
      source: v.object({
        fetch: sideFlagsValidator,
        bscFilters: v.record(v.string(), v.array(v.string())),
        bscSourceFacet: v.optional(bscFacetValidator),
        slIds: v.array(v.string()),
      }),
      /** The deepest prefix on the SOURCE row's own chain. */
      sourcePrefix: v.optional(v.string()),
      parallelPrefix: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    const parallel = await ctx.db.get(args.parallelId);
    if (!parallel) throw new ConvexError(PARALLEL_GONE);
    const resolved = await resolveBuildSource(ctx, parallel);
    if (resolved.status === "notBuildable") {
      throw new ConvexError(resolved.message);
    }
    if (resolved.status === "blocked") {
      return { blockedReason: resolved.blockedReason, sourceKind: resolved.kind };
    }
    const { source, kind } = resolved;
    const { chain, rows } = await loadChain(ctx, args.parallelId);
    const plan = planParallelSides(chain, pausedSides());
    // NEO-681 — named only when that set has a live Set Up run.
    const chainSetId = rows.find((row) => row.level === "setName")?._id;
    const cacheSetId =
      chainSetId && (await liveRun(ctx, chainSetId)) ? chainSetId : undefined;
    // The prefix comes from the source's OWN chain: for an insert that is the
    // parallel's chain less its last row; the Base sits on another branch.
    const sourceChain =
      kind === "insert"
        ? chain.slice(0, -1)
        : (await loadChain(ctx, source._id)).chain;
    const sourcePrefix = prefixOf(sourceChain);
    const parallelPrefix = prefixOf(chain);
    const sourcePlan = planParallelSides(sourceChain, pausedSides());
    const anySourceCard = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) =>
        q.eq("selectorOptionId", source._id),
      )
      .first();
    return {
      sourceId: source._id,
      sourceKind: kind,
      sourceValue: source.value,
      sourceHasCards: anySourceCard !== null,
      owned: plan.owned,
      fetch: plan.fetch,
      paused: plan.paused,
      missing: plan.missing,
      unreachableRow: plan.unreachableRow,
      bscFilters: plan.bscFilters,
      ...(plan.bscSourceFacet ? { bscSourceFacet: plan.bscSourceFacet } : {}),
      bscOverCap: plan.bscOverCap,
      slIds: plan.slIds,
      slOverCap: plan.slOverCap,
      ...(cacheSetId ? { cacheSetId } : {}),
      source: {
        fetch: sourcePlan.fetch,
        bscFilters: sourcePlan.bscFilters,
        ...(sourcePlan.bscSourceFacet ? { bscSourceFacet: sourcePlan.bscSourceFacet } : {}),
        slIds: sourcePlan.slIds,
      },
      ...(sourcePrefix ? { sourcePrefix } : {}),
      ...(parallelPrefix ? { parallelPrefix } : {}),
    };
  },
});

/**
 * One page of the block check over the parallel's current cards, plus how
 * many of them carry a link on each side. The staged-review check runs on the
 * first page only.
 *
 * NEO-752 — `collected` says a collector owns a copy of one of the page's
 * cards. It is not a block: the build then only adds new cards (nothing is
 * deleted), and a scan or a cross-listing beside it does not stop that. So a
 * page that finds scans or a cross-listing keeps looking for a collected card.
 */
export const checkParallelBuildBlocksPage = internalQuery({
  args: {
    parallelId: v.id("selectorOptions"),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.object({
    blockedReason: v.optional(v.string()),
    collected: v.boolean(),
    cards: v.number(),
    linked: sideCountsValidator,
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    if (args.cursor === null && (await reviewStagedOn(ctx, args.parallelId))) {
      return {
        blockedReason: BLOCKED_REVIEW_OPEN,
        collected: false,
        cards: 0,
        linked: { bsc: 0, sportlots: 0 },
        isDone: true,
        continueCursor: "",
      };
    }
    const page = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) =>
        q.eq("selectorOptionId", args.parallelId),
      )
      .paginate({
        numItems: BLOCK_CHECK_CARDS_PER_PAGE,
        cursor: args.cursor,
        // NEO-321 (audit N1) — bounded by bytes as well as rows.
        maximumBytesRead: BLOCK_CHECK_PAGE_BYTES,
      });
    const linked = { bsc: 0, sportlots: 0 };
    let blockedReason: string | undefined;
    let collected = false;
    // NEO-756: same reads, batched. The three reads per card (stock photo,
    // cross-listing, collector) run together across the page, then the answers
    // are folded in page order exactly as the one-at-a-time loop did: cards
    // after the first collected one count toward `linked` only, and
    // `blockedReason` is the first looked-at card with scans (preferred on that
    // card) or a cross-listing.
    const looks = await mapBounded(page.page, async (card) => {
      const [block, owned] = await settleAll<[string | undefined, boolean]>([
        (async () => {
          if (await hasScans(ctx, card)) return BLOCKED_SCANS;
          if (await isCrossListingHome(ctx, card._id)) return BLOCKED_CROSS_LISTED;
          return undefined;
        })(),
        cardIsCollected(ctx, card._id),
      ]);
      return { block, owned };
    });
    page.page.forEach((card, i) => {
      if (card.platformData?.bsc?.ref) linked.bsc++;
      if (card.platformData?.sportlots?.ref) linked.sportlots++;
      if (collected) return;
      if (!blockedReason) blockedReason = looks[i].block;
      // NEO-358 — a collector's card is never deleted, so a build never
      // replaces this parallel's cards (NEO-752: it adds the new ones).
      if (looks[i].owned) collected = true;
    });
    return {
      ...(blockedReason ? { blockedReason } : {}),
      collected,
      cards: page.page.length,
      linked,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

const linkableCardFields = {
  _id: v.id("cardChecklist"),
  cardNumber: v.string(),
  cardName: v.string(),
  namesOnCard: v.array(v.string()),
  isTeamCard: v.boolean(),
  isVariation: v.boolean(),
  cardVariation: v.optional(v.string()),
};

/** NEO-1107 — the chips and held refs the tag tie-break and the source list read. */
const linkedCardFields = {
  attributes: v.optional(v.array(v.string())),
  bscRef: v.optional(v.string()),
  slRef: v.optional(v.string()),
};

const linkableCardValidator = v.object({
  ...linkableCardFields,
  ...linkedCardFields,
  variationOfCardId: v.optional(v.id("cardChecklist")),
  sortOrder: v.number(),
});

const cardPageFields = {
  isDone: v.boolean(),
  continueCursor: v.string(),
  /** Bytes this page's transaction read, for the build's byte cap. */
  bytesRead: v.number(),
};

/** One row- and byte-bounded page of a row's cards (audit N1). */
async function cardPage(
  ctx: QueryCtx,
  selectorOptionId: Id<"selectorOptions">,
  cursor: string | null,
) {
  const page = await ctx.db
    .query("cardChecklist")
    .withIndex("by_selector_option", (q) =>
      q.eq("selectorOptionId", selectorOptionId),
    )
    .paginate({
      numItems: CARD_LOAD_PAGE,
      cursor,
      maximumBytesRead: CARD_LOAD_PAGE_BYTES,
    });
  const bytesRead = (await ctx.meta.getTransactionMetrics()).bytesRead.used;
  return { page, bytesRead };
}

/**
 * One page of the source row's cards (an insert's, or the Base's), reduced to
 * what the link key reads. Paged across transactions and bounded by rows and
 * bytes (NEO-321 audit N1); the action sums the pages against
 * `MAX_INSERT_CARDS_FOR_BUILD` and `MAX_CARD_BYTES_FOR_BUILD`.
 */
export const loadInsertCardsForLink = internalQuery({
  args: {
    sourceId: v.id("selectorOptions"),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.object({
    cards: v.array(
      v.object({
        ...linkableCardValidator.fields,
        pink: v.optional(v.literal(true)),
        awaitingLookup: v.optional(v.literal(true)),
      }),
    ),
    ...cardPageFields,
  }),
  handler: async (ctx, args) => {
    const { page, bytesRead } = await cardPage(ctx, args.sourceId, args.cursor);
    return {
      cards: page.page.map((row) => {
        // NEO-645 (J3), NEO-661 — the card's hold (`parallelBuildHold`), from
        // the row alone, no extra read: pink, or waiting on its team lookup.
        const hold = parallelBuildHold(row);
        const bscRef = row.platformData?.bsc?.ref;
        const slRef = row.platformData?.sportlots?.ref;
        return {
          ...linkableOf(row),
          ...(row.attributes?.length ? { attributes: row.attributes } : {}),
          ...(bscRef ? { bscRef } : {}),
          ...(slRef ? { slRef } : {}),
          ...(hold === "fix" ? { pink: true as const } : {}),
          ...(hold === "lookup" ? { awaitingLookup: true as const } : {}),
          ...(row.variationOfCardId ? { variationOfCardId: row.variationOfCardId } : {}),
          sortOrder: row.sortOrder,
        };
      }),
      isDone: page.isDone,
      continueCursor: page.continueCursor,
      bytesRead,
    };
  },
});

/**
 * One page of the parallel's CURRENT (old) cards: the link key, the refs each
 * holds and its SKU. Read in full before anything is fetched or deleted — it
 * is what the earlier-link tiebreak, the SKU carry (R2) and the classification
 * of every old link are computed from. Paged and bounded like the source's.
 */
export const loadParallelCardsForLink = internalQuery({
  args: {
    parallelId: v.id("selectorOptions"),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.object({
    cards: v.array(
      v.object({
        ...linkableCardFields,
        ...linkedCardFields,
        sku: v.optional(v.string()),
        /** NEO-1107 — what each source printed, and NB's letter (`heldAsPrinted`). */
        sourceNumbers: v.optional(sourceNumbersValidator),
        letteredNumber: v.optional(v.string()),
        /**
         * NEO-752 — the marketplace set the card's link came from (BSC's, else
         * SportLots'), read off its stored `src` slot on the parallel. A born
         * variation is matched to its parent within one marketplace set, as the
         * checklist commit does.
         */
        setId: v.optional(v.string()),
      }),
    ),
    ...cardPageFields,
  }),
  handler: async (ctx, args) => {
    const { page, bytesRead } = await cardPage(ctx, args.parallelId, args.cursor);
    const parallel = await ctx.db.get(args.parallelId);
    return {
      cards: page.page.map((row) => {
        const bscRef = row.platformData?.bsc?.ref;
        const slRef = row.platformData?.sportlots?.ref;
        const bscSrc = row.platformData?.bsc?.src;
        const slSrc = row.platformData?.sportlots?.src;
        const setId =
          (parallel && bscSrc ? idForSlot(parallel, "bsc", bscSrc) : undefined) ??
          (parallel && slSrc ? idForSlot(parallel, "sportlots", slSrc) : undefined);
        return {
          ...linkableOf(row),
          ...(row.attributes?.length ? { attributes: row.attributes } : {}),
          ...(bscRef ? { bscRef } : {}),
          ...(slRef ? { slRef } : {}),
          ...(row.sku ? { sku: row.sku } : {}),
          ...(row.sourceNumbers ? { sourceNumbers: row.sourceNumbers } : {}),
          ...(row.letteredNumber !== undefined ? { letteredNumber: row.letteredNumber } : {}),
          ...(setId ? { setId } : {}),
        };
      }),
      isDone: page.isDone,
      continueCursor: page.continueCursor,
      bytesRead,
    };
  },
});

/**
 * One page of the parallel's staged review state, for the build's freshness
 * scan: how many rows, and the newest sign of life among them. Reads only;
 * the clear runs after EVERY page has been judged, so a live session is never
 * half-deleted.
 */
export const scanParallelReviewPage = internalQuery({
  args: {
    parallelId: v.id("selectorOptions"),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.object({
    rows: v.number(),
    lastActiveAt: v.number(),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("checklistCandidates")
      .withIndex("by_selector_option_and_user", (q) =>
        q.eq("selectorOptionId", args.parallelId),
      )
      .paginate({ numItems: REVIEW_SCAN_PAGE, cursor: args.cursor });
    return {
      rows: page.page.length,
      lastActiveAt: Math.max(0, ...page.page.map((r) => r._creationTime)),
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

/**
 * Delete one page of the parallel's STALE review state: `checklistCandidates`.
 * It is transient dialog state (a Cancel deletes exactly these rows); no
 * player, team, league or card is touched.
 *
 * A row fresher than `cutoff` stops the page before anything in it is
 * deleted and answers `live` — a session started since the scan.
 */
export const clearParallelReviewPage = internalMutation({
  args: { parallelId: v.id("selectorOptions"), cutoff: v.number() },
  returns: v.object({
    candidates: v.number(),
    done: v.boolean(),
    live: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const candidates = await ctx.db
      .query("checklistCandidates")
      .withIndex("by_selector_option_and_user", (q) =>
        q.eq("selectorOptionId", args.parallelId),
      )
      .take(REVIEW_CLEAR_PAGE);
    if (candidates.some((r) => r._creationTime >= args.cutoff)) {
      return { candidates: 0, done: true, live: true };
    }
    for (const row of candidates) await ctx.db.delete(row._id);
    return {
      candidates: candidates.length,
      done: candidates.length < REVIEW_CLEAR_PAGE,
      live: false,
    };
  },
});

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/**
 * Delete one page of the parallel's current cards.
 *
 * Every card in the page is checked BEFORE any is deleted: a scan, a
 * cross-listing home, a collector's copy (NEO-358) or a staged review found
 * here refuses the whole page, so a block that appeared since the action's own
 * check still loses nothing on this page. Each card then goes through the one
 * card delete, `removeCardRow`, exactly as `deleteCard` does it.
 */
export const deleteParallelCardsPage = internalMutation({
  args: {
    parallelId: v.id("selectorOptions"),
    /**
     * The source the action planned the build from. Optional so a call made
     * across a deploy still validates; absent is refused like a moved source.
     */
    sourceId: v.optional(v.id("selectorOptions")),
  },
  returns: v.object({
    deleted: v.number(),
    done: v.boolean(),
    blockedReason: v.optional(v.string()),
    refs: v.object({
      bsc: v.array(v.string()),
      sportlots: v.array(v.string()),
    }),
  }),
  handler: async (ctx, args) => {
    const empty = { bsc: [] as string[], sportlots: [] as string[] };
    // NEO-673 (security audit) — the same source check `insertParallelCardsPage`
    // makes, BEFORE any read or delete: an admin repointing the type's pick to
    // this parallel mid-build makes its cards the set's only source, and they
    // must not be wiped. A parallel that no longer resolves to the source the
    // action planned from stops here, with nothing deleted.
    const parallel = await ctx.db.get(args.parallelId);
    const resolved = parallel ? await resolveBuildSource(ctx, parallel) : undefined;
    if (
      !resolved ||
      resolved.status !== "ok" ||
      args.sourceId === undefined ||
      resolved.source._id !== args.sourceId
    ) {
      console.warn(
        JSON.stringify({ msg: "parallel_delete_page_refused", parallelId: args.parallelId }),
      );
      return {
        deleted: 0,
        done: true,
        // Nothing was removed by THIS page; the action turns it into
        // BLOCKED_CHANGED_MID_BUILD when an earlier page did remove cards.
        blockedReason: BLOCKED_CHANGED_NOTHING_CLEARED,
        refs: empty,
      };
    }
    if (await reviewStagedOn(ctx, args.parallelId)) {
      return { deleted: 0, done: true, blockedReason: BLOCKED_REVIEW_OPEN, refs: empty };
    }
    // NEO-321 (audit N1) — bounded by bytes as well as rows: a byte-split
    // page deletes what it read, and `done` is false until the read reaches
    // the end.
    const read = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) =>
        q.eq("selectorOptionId", args.parallelId),
      )
      .paginate({
        numItems: DELETE_CARDS_PER_PAGE,
        cursor: null,
        maximumBytesRead: DELETE_PAGE_BYTES,
      });
    const page = read.page;
    // NEO-358 — the collector guard, over the whole page before any delete.
    const collected = await collectedCardIds(
      ctx,
      page.map((card) => card._id),
    );
    for (const card of page) {
      if (await hasScans(ctx, card)) {
        return { deleted: 0, done: true, blockedReason: BLOCKED_SCANS, refs: empty };
      }
      if (collected.has(card._id)) {
        return {
          deleted: 0,
          done: true,
          // A collector appeared since the action checked: nothing is removed.
          // The next build sees it and adds new cards only (NEO-752).
          blockedReason: BLOCKED_CHANGED_NOTHING_CLEARED,
          refs: empty,
        };
      }
      if (await isCrossListingHome(ctx, card._id)) {
        return {
          deleted: 0,
          done: true,
          blockedReason: BLOCKED_CROSS_LISTED,
          refs: empty,
        };
      }
    }
    const refs = { bsc: [] as string[], sportlots: [] as string[] };
    const countLedger = createCardCountLedger();
    for (const card of page) {
      const bscRef = card.platformData?.bsc?.ref;
      const slRef = card.platformData?.sportlots?.ref;
      if (bscRef) refs.bsc.push(bscRef);
      if (slRef) refs.sportlots.push(slRef);
      // NEO-313 / NEO-358 — variations promoted, the player and team index
      // rows, the card and the parallel's counts, in this transaction, exactly
      // as `deleteCard` does it. (No cross-listing can be found: a home is
      // refused above.)
      await removeCardRow(ctx, card, countLedger);
    }
    await countLedger.flush(ctx);
    return {
      deleted: page.length,
      done: read.isDone,
      refs,
    };
  },
});

const copyLinkValidator = v.object({
  ref: v.string(),
  setId: v.optional(v.string()),
});

/** Set-level values for the parallel's new rows, resolved once per page. */
export async function parallelSetContext(
  ctx: { db: QueryCtx["db"] },
  parallel: Doc<"selectorOptions">,
): Promise<CardRowSetContext> {
  const { rows } = await loadChain(ctx, parallel._id);
  const sport = rows.find((r) => r.level === "sport");
  const setIndex = rows.findIndex((r) => r.level === "setName");
  const setRow = setIndex === -1 ? undefined : rows[setIndex];
  const brandRow = setIndex > 0 ? rows[setIndex - 1] : undefined;
  const features =
    parallel.features && Object.keys(parallel.features).length > 0
      ? parallel.features
      : undefined;
  return {
    sportSkuCode: sport?.sportConfig?.skuCode,
    sportValue: sport?.value ?? "",
    setNameValue: setRow?.value,
    // NEO-272 — read off a row that IS a manufacturer, or not at all.
    manufacturerBrandUnknown:
      brandRow?.level === "manufacturer"
        ? brandRow.metadata?.isBrandUnknown === true
        : undefined,
    inheritedFeatures: features,
    // NEO-335 — the insert role (the parallel's insert parent, when it is
    // one), the parallel leaf and the nearest short name, read off the same
    // rows the commit prelude reads, leaf first. `loadChain` is root first.
    ...titleChainFacts([...rows].reverse()),
    // NEO-1099 — off the parallel's effective leagues.
    ...((await effectiveSplitSeason(ctx, parallel._id, rows)) ? { splitSeason: true } : {}),
  };
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((s, i) => s === b[i]);
}

/**
 * One copy a page inserts, as the action linked it (NEO-312). Shared by the
 * rebuild's page (`insertParallelCardsPage`) and the new-cards page
 * (`insertNewParallelCardsPage`, NEO-752).
 */
const copyValidator = v.object({
  sourceCardId: v.id("cardChecklist"),
  /** What the action linked; the source must still say exactly this. */
  expect: v.object({
    cardNumber: v.string(),
    cardName: v.string(),
    namesOnCard: v.array(v.string()),
  }),
  bsc: v.optional(copyLinkValidator),
  sportlots: v.optional(copyLinkValidator),
  printRun: v.optional(v.number()),
  /** NEO-714 — the copy's own print run that is not serial numbered. */
  unnumberedPrintRun: v.optional(v.number()),
  /**
   * NEO-616 — the parallel's own number, for a card whose marketplace or
   * checklist number differs from its source's only in the prefix. Absent:
   * the copy takes its source's number.
   */
  cardNumber: v.optional(v.string()),
  keepSku: v.optional(v.string()),
  /** NEO-1107 — the parallel's own row for this card is tagged numbered. */
  rowNumbered: v.optional(v.literal(true)),
});
type CopyArg = Infer<typeof copyValidator>;

/**
 * What one insert page reads once and every card on it shares: the set
 * context, the player and team name caches, the parallel's defaults, the count
 * ledger and the lookups owed. `writes` is the page's running write count (see
 * `INSERT_PAGE_WRITE_BUDGET`).
 */
type CopyPageEnv = Awaited<ReturnType<typeof openCopyPage>>;

async function openCopyPage(
  ctx: MutationCtx,
  {
    parallelId,
    parallel,
    sourceId,
    sourceRow,
    parallelSnapshot,
    remap,
    itemCount,
  }: {
    parallelId: Id<"selectorOptions">;
    parallel: Doc<"selectorOptions">;
    sourceId: Id<"selectorOptions">;
    sourceRow: Doc<"selectorOptions">;
    parallelSnapshot: Record<string, string> | undefined;
    remap: ReadonlyArray<{ from: Id<"cardChecklist">; to: Id<"cardChecklist"> }>;
    itemCount: number;
  },
) {

  // ── set-level values, once per page ─────────────────────────────────────
  const set = await parallelSetContext(ctx, parallel);
  const toStored = await resolveCardSlots(ctx, parallelId);
  // NEO-313 — the copies' player index is keyed by the PARALLEL's sport
  // (the card's own chain), walked once per page; `insertCardRow` writes the
  // rows, and (NEO-358) stamps the sport on every copy as `sportId`.
  let pageSport: { id: Id<"selectorOptions"> | undefined } | undefined;
  // NEO-569 — team and set league reads for the copies, once per page.
  const leagueCache = newCardLeagueCache();
  // NEO-743 — the card-tag vocabulary, read once per page if a copy needs it.
  const tagCache = newAttributeTagReadCache();
  // NEO-856 — the sticker caption word table and the players' short caption names, read once per page.
  const captionCache = newCaptionWordRowsCache();
  const parallelSport = async (): Promise<Id<"selectorOptions"> | undefined> => {
    pageSport ??= {
      id: await findSportForSelectorOption(ctx, parallelId),
    };
    return pageSport.id;
  };

  const newIdOf = new Map<string, Id<"cardChecklist">>();
  for (const { from, to } of remap) newIdOf.set(from, to);

  // NEO-535 — one lookup cache for the page: the copies' names below, and
  // the source cards' stored inputs when a copy's title needs the source's
  // hand edit (`listingInputsForStoredCard` reads the same maps the same
  // way, so a name is read once per page whichever asks first).
  const lookup = newStoredCardReadCache();
  const playerName = lookup.players;
  const teamName = lookup.teams;
  const namesOf = async <T extends "players" | "teams">(
    ids: Array<Id<T>> | undefined,
    cache: Map<string, string | null>,
    read: (id: Id<T>) => Promise<string | null>,
  ): Promise<string[]> => {
    const out: string[] = [];
    for (const id of ids ?? []) {
      if (!cache.has(id)) cache.set(id, await read(id));
      const name = cache.get(id);
      if (name) out.push(name);
    }
    return out;
  };

  const readPlayerName = async (id: Id<"players">) => (await ctx.db.get(id))?.name ?? null;
  // NEO-606 — through the shared reader, so a team's split lands in the
  // cache beside its name (`splitsOf` below reads it from there).
  const readTeamName = (id: Id<"teams">) => teamNameFor(ctx, id, lookup);
  const splitsOf = (ids: Array<Id<"teams">> | undefined): ListingTeamSplit[] => {
    const out: ListingTeamSplit[] = [];
    for (const id of ids ?? []) {
      const split = lookup.teamSplits.get(id as string);
      if (split) out.push(split);
    }
    return out;
  };

  // NEO-528 round 3 — "Player on every card": the player and cameos a card
  // born on THIS parallel gets (the nearest row up the parallel's own chain
  // that stores each), read once per page, before the first copy. Applied
  // to each copy after what it copies, through the same per-card rule every
  // new card follows (`bornCardPlayers`).
  const defaultsSport = itemCount > 0 ? await parallelSport() : undefined;
  const parallelDefaults =
    itemCount > 0
      ? await effectiveCardPlayerDefaults(ctx, parallelId, {
          ...(defaultsSport ? { sportId: defaultsSport } : {}),
          cache: newSelectorRowCache(),
        })
      : null;
  // NEO-528 round 3 — the Set Team gap: the parallel's own set-level team
  // (`teamIds`, copied down at its creation) goes on a copy that arrives
  // with no team of its own, as it does on a card the commit inserts. Read
  // and named once per page.
  //
  // NEO-556 — or the parallel's "No Team" (`noTeamDefault`, copied down the
  // same way): a copy that would be born with no team and no ruling is
  // stamped "carries no team" when `noTeamCardVerdict` says so, credited to
  // whoever set the No Team (a background path acting on that answer).
  const parallelDefault = teamDefaultOf(parallel);
  const parallelTeamIds =
    parallelDefault.kind === "teams" ? parallelDefault.teamIds : undefined;
  const parallelNoTeam =
    parallelDefault.kind === "noTeam" ? parallelDefault.noTeamDefault : undefined;
  const parallelTeamNames = await namesOf(parallelTeamIds, teamName, readTeamName);
  const parallelTeamSplits = splitsOf(parallelTeamIds);

  return {
    parallelId,
    parallel,
    sourceId,
    sourceRow,
    parallelSnapshot,
    set,
    toStored,
    parallelSport,
    leagueCache,
    tagCache,
    captionCache,
    newIdOf,
    lookup,
    playerName,
    teamName,
    namesOf,
    readPlayerName,
    readTeamName,
    splitsOf,
    parallelDefaults,
    parallelTeamIds,
    parallelNoTeam,
    parallelTeamNames,
    parallelTeamSplits,
    // NEO-752 — the set's year, read once per page and only for a born card
    // whose printed name several NB players answer to (the card-year narrowing).
    setYearCache: {} as { read?: true; year?: number },
    // NEO-752 — what a card born on this page shares with the others, as the
    // checklist commit shares it across a chunk: one card-year team cache (the
    // transaction's read ceiling for the tie-break), one place search per name,
    // the set's leagues for a printed place, the sport's no-team default and the
    // career tier of the team fill.
    cardYearTeamCache: createCardYearTeamCache(),
    placeCache: new Map<string, Promise<Doc<"teams">[]>>(),
    setLeagueIds: undefined as Promise<ReadonlySet<string>> | undefined,
    sportNoTeam: createSportNoTeamReader(ctx),
    careerFill: undefined as ReturnType<typeof createCareerTeamFill> | undefined,
    // NEO-923 — a born card's own teams, read once per page for the name rule.
    autoChipTeams: newTeamFormsCache(),
    // NEO-358 — every card adds to the parallel's counts; flushed once, last.
    countLedger: createCardCountLedger(),
    // NEO-556 — cards born owing a BSC team lookup, queued once per page
    // after the loop (see `bscTeamLookupOwed`).
    lookupOwed: [] as Array<Id<"cardChecklist">>,
    // NEO-528 round 3 — writes so far; see `INSERT_PAGE_WRITE_BUDGET`.
    writes: 0,
  };
}

/**
 * Past the page's write budget, or short of read room: the rest of the page's
 * cards go on the next call. NEO-528 — room for the most one more card can
 * write, plus the page's one lookup schedule (NEO-556).
 */
async function copyPageIsFull(ctx: MutationCtx, env: CopyPageEnv): Promise<boolean> {
  if (env.writes + MAX_COPY_WRITES + LOOKUP_SCHEDULE_WRITES > INSERT_PAGE_WRITE_BUDGET) {
    return true;
  }
  return !(await roomToRead(ctx));
}

/**
 * NEO-556 — the page's cards' own BSC team lookups, onto the one-slot
 * `bscTeamPool` lane, as the checklist commit queues a synced card's. One
 * schedule per page (the enqueue chunks itself), so the page stays a fixed
 * size and runnable where the workpool component is not mounted.
 */
async function closeCopyPage(
  ctx: MutationCtx,
  env: CopyPageEnv,
  queuedBy: string | undefined,
): Promise<void> {
  await env.countLedger.flush(ctx);
  if (env.lookupOwed.length > 0) {
    await ctx.scheduler.runAfter(0, internal.bscTeamPool.enqueueBscTeamChecks, {
      cardChecklistIds: env.lookupOwed,
      ...(queuedBy !== undefined ? { queuedBy } : {}),
    });
  }
}

type CopyOutcome =
  | { kind: "missing" }
  | { kind: "changed" }
  | {
      kind: "created";
      from: Id<"cardChecklist">;
      to: Id<"cardChecklist">;
      /** The copy's title still fails (NEO-535): the Card titles dialog's count. */
      titleFails: boolean;
    };

/**
 * One copy: re-read its source here, inside the transaction, and write the
 * card (see `insertParallelCardsPage`). Moved out of that mutation's loop
 * unchanged so the new-cards page copies a card exactly as the rebuild does.
 */
async function insertOneCopy(
  ctx: MutationCtx,
  env: CopyPageEnv,
  copy: CopyArg,
  ledger: CardCountLedger,
): Promise<CopyOutcome> {
  const {
    parallelId,
    parallel,
    sourceId,
    sourceRow,
    parallelSnapshot,
    set,
    toStored,
    parallelSport,
    leagueCache,
    tagCache,
    captionCache,
    newIdOf,
    lookup,
    playerName,
    teamName,
    namesOf,
    readPlayerName,
    readTeamName,
    splitsOf,
    parallelDefaults,
    parallelTeamIds,
    parallelNoTeam,
    parallelTeamNames,
    parallelTeamSplits,
  } = env;
  let titleFails = false;

  const source = await ctx.db.get(copy.sourceCardId);
  if (!source || source.selectorOptionId !== sourceId) {
    return { kind: "missing" };
  }
  if (
    source.cardNumber !== copy.expect.cardNumber ||
    source.cardName !== copy.expect.cardName ||
    !sameStrings(namesOnCardOf(source), copy.expect.namesOnCard)
  ) {
    // The insert card was edited after it was linked: its link may no
    // longer be its own. Left off rather than copied on a stale match.
    return { kind: "changed" };
  }

  // The variation pair travels together or not at all.
  let variation: {
    variationOfCardId?: Id<"cardChecklist">;
    variationParentManual?: boolean;
  } = {};
  if (source.variationOfCardId) {
    const parentCopy = newIdOf.get(source.variationOfCardId);
    const parentRow = parentCopy ? await ctx.db.get(parentCopy) : null;
    if (parentCopy && parentRow?.selectorOptionId === parallelId) {
      variation = {
        variationOfCardId: parentCopy,
        ...(source.variationParentManual !== undefined
          ? { variationParentManual: source.variationParentManual }
          : {}),
      };
    }
  } else if (source.variationParentManual !== undefined) {
    variation = { variationParentManual: source.variationParentManual };
  }

  const playerNames = await namesOf(source.playerIds, playerName, readPlayerName);
  const sourceTeamNames = await namesOf(source.teamOnCardIds, teamName, readTeamName);
  const sourceTeamSplits = splitsOf(source.teamOnCardIds);
  // NEO-528 — the copy pictures the same people as the card it copies:
  // its cameos travel with it (one no longer in NB is left off), then the
  // parallel's defaults: its player on a copy that names nobody and holds
  // no pending name (a copied cameo who is that player moves up), and its
  // cameos added. A player the card names is never replaced. Nor is a
  // card whose listing named someone (`listingNamedPlayer`, even a name
  // ruled "not a person"): it stays blank, exactly as the commit left the
  // card it copies (Jason, 2026-11-15). Its cameos still go on.
  await namesOf(source.secondaryPlayerIds, playerName, readPlayerName);
  const born = bornCardPlayers(
    source,
    { playerNames, cameoName: (id) => playerName.get(id as string) ?? null },
    source.listingNamedPlayer === true && parallelDefaults
      ? { ...parallelDefaults, playerId: null, player: null }
      : parallelDefaults,
  );
  // NEO-661: a source card still waiting on its team lookup, or pink, holds
  // the whole build back before this point, so the Set Team / No Team
  // defaults below now reach a copy only through a lookup that answers
  // mid-build (`bscTeamLookupOwed`, `applyBscTeamResolution`), not from a
  // source that was waiting when the build started.
  // The Set Team gap, fill-empty only: never over a card's own team or a
  // team name waiting for review (`defaultTeamOnCardIds`), never on a
  // card an operator ruled teamless, and never where a listing named a
  // team NB could not match (product invariant 8: that card is the
  // operator's to settle).
  const teamDefault =
    source.teamNoneConfirmedAt === undefined && source.bscTeamName === undefined
      ? defaultTeamOnCardIds(
          { teamOnCardIds: source.teamOnCardIds, pendingTeamNames: source.pendingTeamNames },
          parallelTeamIds ? { teamIds: parallelTeamIds } : null,
        )
      : { ids: undefined, defaulted: false };
  const teamOnCardIds = teamDefault.defaulted ? teamDefault.ids : source.teamOnCardIds;
  const teamNames = teamDefault.defaulted ? parallelTeamNames : sourceTeamNames;
  const teamSplits = teamDefault.defaulted ? parallelTeamSplits : sourceTeamSplits;
  // NEO-556 — under the parallel's No Team, asked of the copy as it will
  // be born: its teams and pending names, the lookup bookkeeping it
  // carries from its source, and ITS OWN BSC link. A listing that names a
  // team, or a BSC lookup still to run on the copy, holds the stamp back
  // (product invariant 8); `applyBscTeamResolution` stamps it once BSC
  // answers with no team. That lookup is queued below, after the page
  // (`bscTeamLookupOwed`). A source the operator ruled teamless already
  // carries its own stamp (below), so it reads `alreadyNoTeam`.
  const copyNoTeamStamp =
    parallelNoTeam &&
    noTeamCardVerdict({
      teamOnCardIds,
      pendingTeamNames: source.pendingTeamNames,
      teamNoneConfirmedAt: source.teamNoneConfirmedAt,
      bscTeamName: source.bscTeamName,
      teamCheckDoneAt: source.teamCheckDoneAt,
      teamCheckOutcome: source.teamCheckOutcome,
      platformData: copy.bsc ? { bsc: { ref: copy.bsc.ref } } : {},
    }).verdict === "stamp"
      ? stampNoTeam(parallelNoTeam.setByUserId, Date.now())
      : undefined;

  // NEO-923 — the chips the copy's name earns (TC: named after its team, STAD:
  // a stadium), read off the copy's own row as for `teamCard` below, with the
  // same NEO-915 dispute guard.
  const copyAutoChips = await autoChipsOfCard(
    ctx,
    {
      cardName: source.cardName,
      linkedPlayerCount: born.playerIds?.length ?? 0,
      pendingPlayerNames: source.pendingPlayerNames,
      teamOnCardIds,
      pendingTeamNames: source.pendingTeamNames,
      playersInDispute: (source.sourceDisagreements ?? []).some((e) => e.field === "players"),
    },
    env.autoChipTeams,
  );
  // NEO-645 — the review state (`sourceDisagreements`, `sourceNumbers`)
  // does NOT travel: it is the source card's own.
  const card: NewCardRow = {
    selectorOptionId: parallelId,
    cardNumber: copy.cardNumber ?? source.cardNumber,
    cardName: source.cardName,
    // NEO-254 — the pair, together (the source's, or the parallel's
    // default player on a copy that had none).
    playerIds: born.playerIds,
    playerLinks: born.playerLinks,
    cameos: born.cameos,
    teamOnCardIds,
    // NEO-569 — the copy carries its source's league while it carries
    // the source's teams; a copy given the parallel's Set Team derives
    // its own from that team.
    ...(!teamDefault.defaulted && source.leagueId ? { leagueId: source.leagueId } : {}),
    // NEO-693 — the source card's chips, plus the trait defaults the
    // PARALLEL node itself carries (production's `copyFeaturesForParallel`
    // started from `parallelSnapshot`, so a parallel's own Short Print or
    // Reprint reached its copies). A chip is the card's only record of a
    // trait, so the copy's title and stored chips agree.
    //
    // Production's `parallelOwns` test (`copyFeaturesForParallel`): a
    // trait whose value the parallel sets differently from the insert's
    // is the parallel's, so the source's chip for it is dropped and the
    // parallel's own comes back through its snapshot.
    attributes: bornCardAttributes({
      attributes: withoutParallelOwnedTraitChips(
        bornCardAttributes({
          attributes: source.attributes,
          copy: true,
        }),
        sourceRow.features,
        parallelSnapshot,
      ),
      inheritedFeatures: parallelSnapshot,
      // NEO-743 — a copy born with a team and no player is a team card,
      // read off the copy's own row (its default player and Set Team
      // included), not off its source.
      //
      // NEO-915 — not when the source's players are still in dispute: the
      // source holds no player for it, but its sources name someone, and the
      // copy (which does not carry the review state) must not read that as
      // a team card.
      teamCard:
        !(source.sourceDisagreements ?? []).some((e) => e.field === "players") &&
        isTeamCardShape({
          players: [...(born.playerIds ?? []), ...(source.pendingPlayerNames ?? [])],
          teams: [...(teamOnCardIds ?? []), ...(source.pendingTeamNames ?? [])],
        }),
      autoChips: copyAutoChips,
    }),
    printRun: copy.printRun,
    // NEO-714 — the copy's own marketplace row's value, never the source's.
    unnumberedPrintRun: copy.unnumberedPrintRun,
    cardVariation: source.cardVariation,
    // NEO-693 — carried wherever `cardVariation` is (an ERR / UER detail).
    ...(source.cardError !== undefined ? { cardError: source.cardError } : {}),
    // A legacy row may still carry it; observed only, never stored.
    autographType: source.autographType,
    platformData: toStored({
      ...(copy.bsc ? { bsc: copy.bsc } : {}),
      ...(copy.sportlots ? { sportlots: copy.sportlots } : {}),
    }),
    pendingPlayerNames: source.pendingPlayerNames ?? [],
    // NEO-528 round 3 — the copy comes from the same listing, so it
    // carries the claim forward (a parallel of this parallel holds the
    // default back too).
    ...(source.listingNamedPlayer === true ? { listingNamedPlayer: true as const } : {}),
    pendingTeamNames: source.pendingTeamNames ?? [],
    sortOrder: source.sortOrder,
    playerNames: born.playerNames,
    teamNames,
    ...(teamSplits.length > 0 ? { teamSplits } : {}),
    // Hobby A4 — the insert card's own facts (an autograph, Signed By,
    // a short print) survive; the parallel's snapshot wins on what the
    // parallel IS.
    baseFeatures: copyFeaturesForParallel({
      insertSnapshot: sourceRow.features,
      parallelSnapshot,
      insertCardFeatures: source.features,
    }),
    // NEO-321 — the copy is a card OF this parallel: its parallelName
    // (and so its listing title) is the parallel row's own NB name.
    parallelName: parallel.value,
    ...(copy.keepSku ? { keepSku: copy.keepSku } : {}),
    carried: {
      teamCheckDoneAt: source.teamCheckDoneAt,
      // NEO-345 — the stamp's reason travels with the stamp.
      teamCheckOutcome: source.teamCheckOutcome,
      bscTeamName: source.bscTeamName,
      teamNoneConfirmedAt:
        copyNoTeamStamp?.teamNoneConfirmedAt ?? source.teamNoneConfirmedAt,
      teamNoneConfirmedByUserId:
        copyNoTeamStamp?.teamNoneConfirmedByUserId ?? source.teamNoneConfirmedByUserId,
      ...variation,
    },
  };

  // NEO-1107 — NUM says what THIS parallel's card is, both ways: its run
  // (settled as the insert settles it) or its own row's tag. Every other chip
  // carries as above.
  card.attributes = withNumberedChip(card.attributes ?? [], {
    printRun: bornCardPrintRun(copy.printRun, set.inheritedFeatures),
    rowAttributes: copy.rowNumbered ? ["NUM"] : [],
  });

  // NEO-535 — the copy's title, in Jason's order (features/carriedTitle):
  // the builder's own for the parallel card; else the source's hand edit,
  // re-headed; else the builder's flagged result, counted for the Card
  // titles dialog. The assessment is the one `insertCardRow` makes from
  // the same card and set, so "fits" here is "fits" there. The source's
  // stored inputs are read only for a copy that fails.
  // NEO-528 — the names the copy is born with (its default player and
  // its cameos included), the ones `insertCardRow` titles it from.
  // NEO-743 — the card-tag vocabulary, so this assessment reads the chips
  // as `insertCardRow` will (it reads it through the same page cache).
  const cardTags = await tagMapForAttributes(ctx, card.attributes, tagCache);
  const { inputs, assessment } = assessNewCardListing(
    card,
    cardTags ? { ...set, attributeTags: cardTags } : set,
    {
      playerNames: card.playerNames,
      teamNames: card.teamNames,
      teamSplits: card.teamSplits,
      cameoNames: born.cameos.map((c) => c.name),
      // NEO-645 — the name `insertCardRow` titles the copy with.
      cardName: card.cardName,
      printedPlayerNames: (card.playerLinks ?? []).map((l) => l.nameOnCard),
    },
  );
  let outcome: ParallelCopyTitle | undefined =
    assessment.fits && !assessment.tidyUp
      ? { ...assessment, failing: false }
      : undefined;
  if (outcome === undefined) {
    const { inputs: sourceInputs } = await listingInputsForStoredCard(ctx, source, lookup);
    outcome = assessParallelCopyTitle(
      inputs,
      carriedTitleRest({
        sourceTitle: source.listingTitle,
        sourceFlagged: storedTitleFails(source),
        sourceInputs,
      }),
      sourceInputs.unnumberedPrintRun,
    );
  }
  if (outcome.failing) {
    titleFails = true;
  } else if (outcome.carried) {
    // The operator's own words, so never flagged (NEO-335's rule).
    card.listingTitle = outcome.title;
  } else if (!outcome.coreFits) {
    // Built from the box and fits with full names: the box was the
    // answer, so the copy is not flagged cut short.
    card.listingTitleKept = outcome.title;
  }

  const newId = await insertCardRow(
    ctx,
    card,
    set,
    { sport: parallelSport, leagueCache, tagCache, captionCache },
    ledger,
  );
  env.writes +=
    (copy.keepSku ? 1 : 2) +
    (born.playerIds?.length ?? 0) +
    (teamOnCardIds?.length ?? 0) +
    born.cameos.length;
  newIdOf.set(source._id, newId);
  if (
    bscTeamLookupOwed({
      hasBscRef: copy.bsc !== undefined,
      teamOnCardIds,
      teamCheckDoneAt: source.teamCheckDoneAt,
      teamNoneConfirmedAt:
        copyNoTeamStamp?.teamNoneConfirmedAt ?? source.teamNoneConfirmedAt,
    })
  ) {
    env.lookupOwed.push(newId);
  }
  return { kind: "created", from: source._id, to: newId, titleFails };
}


/**
 * Insert one page of copies onto the parallel.
 *
 * Each copy re-reads its source card HERE, inside the transaction, and skips
 * it (counted in `skippedChangedSource`) when its number, name or printed
 * names are no longer what the action linked — or it is gone. The NB-owned
 * fields are copied (M3); features are the parallel's snapshot, the insert
 * card's own card-level facts and then its observed facts
 * (`copyFeaturesForParallel`); listing text, SKU (or the kept SKU, R2) and
 * `platformData` with `src` on the parallel's own slots go through the shared
 * `insertCardRow`, so a copy is born exactly like a synced card. `printRun` is
 * the linked SportLots card's only. `imageUrls` is never copied. The only
 * background work queued is NEO-556's: the BSC team lookup for each copy born
 * owing one (`bscTeamLookupOwed`), one schedule per page.
 *
 * NEO-528 round 3 — after the copy, the PARALLEL's "Player on every card"
 * defaults (its own or the nearest row's above it) go through the per-card
 * rule every new card follows (`cardRowCreate.bornCardPlayers`): its player on
 * a copy that names nobody, its cameos after the copy's own. And its own
 * set-level team (`teamIds`) on a copy with no team of its own, as the commit
 * does for a card it inserts. A page also stops at `INSERT_PAGE_WRITE_BUDGET`
 * writes and hands the rest back through `processed`.
 *
 * `remap` carries the new ids of variation PARENTS copied on earlier pages; a
 * variation whose parent was not copied loses the link (and its manual flag)
 * together, never one without the other.
 *
 * The concurrency guard runs before any write: with no `firstCreatedId` (this
 * run has created nothing yet) the parallel must hold no cards; with one, that
 * card must still exist on the parallel. Otherwise `changed` and nothing is
 * written.
 *
 * NEO-321 — before that, the target's source is resolved again here
 * (`resolveBuildSource`) and must still be `sourceId`: the row the action
 * linked against. Anything else is `changed` too (audit S1), never a throw. `insertId` is the NEO-312 name of `sourceId`, accepted so an
 * action already running across a deploy still lands; exactly one is sent.
 */
export const insertParallelCardsPage = internalMutation({
  args: {
    parallelId: v.id("selectorOptions"),
    sourceId: v.optional(v.id("selectorOptions")),
    /** @deprecated NEO-321 — the NEO-312 name of `sourceId`. */
    insertId: v.optional(v.id("selectorOptions")),
    firstCreatedId: v.optional(v.id("cardChecklist")),
    copies: v.array(copyValidator),
    remap: v.array(
      v.object({ from: v.id("cardChecklist"), to: v.id("cardChecklist") }),
    ),
    /**
     * NEO-628 — the operator building (the action's verified Clerk subject),
     * passed to the team lane for the copies' lookups. Never read here.
     */
    queuedBy: v.optional(v.string()),
  },
  returns: v.object({
    created: v.array(
      v.object({ from: v.id("cardChecklist"), to: v.id("cardChecklist") }),
    ),
    /** Sources gone since the action read them. */
    missing: v.number(),
    /** Sources whose number, name or printed names changed since. */
    skippedChangedSource: v.number(),
    /**
     * NEO-321 (audit N1) — how many of `copies`, from the front, this page
     * consumed (copied, missing or skipped). Fewer than sent when the read
     * budget ran low; the action sends the rest again.
     */
    processed: v.number(),
    /**
     * Nothing was written: another build got here first, or the parallel or
     * its source no longer resolves as the action linked it (audit S1).
     */
    changed: v.boolean(),
    /**
     * NEO-535 — copies born with a title that still fails (over 80 after every
     * cut, or short a first name, and no hand edit on the source to carry):
     * the Card titles dialog's count. Optional so a page answered across a
     * deploy still validates.
     */
    titlesToFix: v.optional(v.number()),
  }),
  handler: async (ctx, args) => {
    // NEO-321 (security audit S1) — by the time a page runs, the parallel's
    // old cards are already deleted. So a target or source that no longer
    // resolves to what the action linked against (the parallel deleted or
    // moved, the Base renamed mid-run, a second Base titled) answers the `changed` sentinel and writes nothing, rather than
    // throwing: the action then reports BLOCKED_CHANGED_MID_BUILD with the
    // deleted count and the links that went with them.
    const refuse = (why: "gone" | "notBuildable" | "blocked" | "sourceMoved") => {
      // Ids and a fixed word only.
      console.warn(
        JSON.stringify({ msg: "parallel_insert_page_refused", parallelId: args.parallelId, why }),
      );
      return { created: [], missing: 0, skippedChangedSource: 0, processed: 0, changed: true };
    };
    const parallel = await ctx.db.get(args.parallelId);
    if (!parallel) return refuse("gone");
    const resolved = await resolveBuildSource(ctx, parallel);
    if (resolved.status === "notBuildable") return refuse("notBuildable");
    if (resolved.status === "blocked") return refuse("blocked");
    const sourceId = args.sourceId ?? args.insertId;
    if (sourceId === undefined || resolved.source._id !== sourceId) {
      return refuse("sourceMoved");
    }
    const sourceRow = resolved.source;
    // Risk 2 — a legacy snapshot's wrong `cardType` is not copied.
    const parallelSnapshot = snapshotForCopies(parallel, resolved.parent);

    // ── the concurrency guard, before any write ─────────────────────────────
    if (args.firstCreatedId === undefined) {
      const any = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) =>
          q.eq("selectorOptionId", args.parallelId),
        )
        .first();
      if (any) {
        return { created: [], missing: 0, skippedChangedSource: 0, processed: 0, changed: true };
      }
    } else {
      const first = await ctx.db.get(args.firstCreatedId);
      if (!first || first.selectorOptionId !== args.parallelId) {
        return { created: [], missing: 0, skippedChangedSource: 0, processed: 0, changed: true };
      }
    }

    const env = await openCopyPage(ctx, {
      parallelId: args.parallelId,
      parallel,
      sourceId,
      sourceRow,
      parallelSnapshot,
      remap: args.remap,
      itemCount: args.copies.length,
    });
    const created: Array<{ from: Id<"cardChecklist">; to: Id<"cardChecklist"> }> = [];
    let missing = 0;
    let skippedChangedSource = 0;
    let processed = 0;
    let titlesToFix = 0;
    for (const copy of args.copies) {
      // NEO-321 (audit N1) — a source card's size is unknown until it is
      // read, so ask for room first; the rest of the page goes next call.
      if (processed > 0 && (await copyPageIsFull(ctx, env))) break;
      processed++;
      const done = await insertOneCopy(ctx, env, copy, env.countLedger);
      if (done.kind === "missing") {
        missing++;
        continue;
      }
      if (done.kind === "changed") {
        skippedChangedSource++;
        continue;
      }
      created.push({ from: done.from, to: done.to });
      if (done.titleFails) titlesToFix++;
    }
    await closeCopyPage(ctx, env, args.queuedBy);
    return {
      created,
      missing,
      skippedChangedSource,
      processed,
      changed: false,
      titlesToFix,
    };
  },
});

// ---------------------------------------------------------------------------
// NEO-752 — a collected parallel: add only the new marketplace cards
// ---------------------------------------------------------------------------

/**
 * A marketplace card no source card claims, as the action planned it
 * (`planNewParallelCards`): born as a card of the parallel from the
 * marketplace row, never copied.
 */
const bornValidator = v.object({
  /** The marketplace's number as given, trimmed; across sides the one NB prefers (`preferCardNumber`). */
  cardNumber: v.string(),
  cardName: v.string(),
  /** The names the listing prints on the card (BSC's, else SportLots'). */
  players: v.array(v.string()),
  bsc: v.optional(copyLinkValidator),
  sportlots: v.optional(copyLinkValidator),
  printRun: v.optional(v.number()),
  unnumberedPrintRun: v.optional(v.number()),
  isVariation: v.optional(v.boolean()),
  cardVariation: v.optional(v.string()),
  /**
   * The team names the listing prints (BSC's, else SportLots', as the commit's
   * `bsc.teams ?? sl.teams`). The marketplace names a team, so no automated rule
   * writes a different one (product invariant 8): each one that resolves as the
   * commit resolves it is the card's team; the rest stay pending names for the
   * operator.
   */
  teams: v.optional(v.array(v.string())),
  /**
   * NEO-915 — the tags taken off the end of the name on either side, born as
   * chips (never the row's other attributes), and the manager claim for MGR.
   */
  claimedChips: v.optional(v.array(v.string())),
  isManager: v.optional(v.boolean()),
  /** NEO-591 — a card both sides printed, under different numbers: both, clipped. */
  sourceNumbers: v.optional(sourceNumbersValidator),
  /** NEO-1107 — the letter NB gave the card; equals `cardNumber`. */
  letteredNumber: v.optional(v.string()),
  /** The action's own name for this card, so a later variation can name it as its parent. */
  key: v.optional(v.string()),
  /** A variation's parent: a card already on the parallel, or one copied this run. */
  variationOfCardId: v.optional(v.id("cardChecklist")),
  /** A variation's parent born in this same call (`key` of the parent). */
  variationOfBornKey: v.optional(v.string()),
  /** NEO-917 — a rebuild only: the SKU of the old card this one clearly replaces. */
  keepSku: v.optional(v.string()),
  /** NEO-1107 — the row this card is born from is tagged numbered. */
  rowNumbered: v.optional(v.literal(true)),
  /** NEO-1107 — the claims of a checklist row this card is built from. */
  isRookie: v.optional(v.literal(true)),
  isProspect: v.optional(v.literal(true)),
  /** NEO-1107 — that row says "No Team": confirmed by the admin who built it. */
  noTeamByUserId: v.optional(v.string()),
});
type BornArg = Infer<typeof bornValidator>;

/** Cards at one number read for the "already here" check (numbers are never unique). */
const SAME_NUMBER_SCAN = 200;

/**
 * Idempotency: does a card of the parallel at `cardNumber` already hold one of
 * these marketplace refs? A page that ran twice (a retry, a second tab) adds a
 * card once.
 */
async function parallelHoldsRef(
  ctx: MutationCtx,
  parallelId: Id<"selectorOptions">,
  cardNumber: string,
  refs: { bsc?: string; sportlots?: string },
): Promise<boolean> {
  const rows = await ctx.db
    .query("cardChecklist")
    .withIndex("by_selector_option_and_number", (q) =>
      q.eq("selectorOptionId", parallelId).eq("cardNumber", cardNumber),
    )
    .take(SAME_NUMBER_SCAN);
  return rows.some(
    (row) =>
      (refs.bsc !== undefined && row.platformData?.bsc?.ref === refs.bsc) ||
      (refs.sportlots !== undefined && row.platformData?.sportlots?.ref === refs.sportlots),
  );
}

type BornOutcome =
  | { kind: "deferred" }
  | { kind: "born"; id: Id<"cardChecklist">; label: string; titleFails: boolean };

/** The set's year, read once per page (`setYearCache`) and only when a rule asks. */
async function bornSetYear(ctx: MutationCtx, env: CopyPageEnv): Promise<number | undefined> {
  if (!env.setYearCache.read) {
    env.setYearCache.read = true;
    env.setYearCache.year = await findSetYearForSelectorOption(ctx, env.parallelId);
  }
  return env.setYearCache.year;
}

/**
 * One card born from a marketplace row (NEO-752, D4). Built as the checklist
 * commit builds a synced card (`commitChunk`'s insert branch), with the parts
 * the commit's own functions already answer:
 *
 *   - the number and the name are stored as the marketplace row gave them
 *     (the adapter has already cleaned the name), as the commit stores a
 *     card's `cardNumber` and `cardName`;
 *   - each printed name resolves to a player only when `namesakesForAutoLink`
 *     finds exactly one (more than 32 namesakes is never matched), or, for
 *     several, when `narrowSameNamePlayersByCardYear` leaves exactly one (the set's year, then the printed team); every other
 *     name stays a pending name for the operator (`boundPendingNames`). The
 *     narrowing shares one card-year cache per page, as the commit's prelude
 *     does, and reads every namesake's whole career before it answers
 *     (NEO-873); when a name does not fit in what that cache's read ceiling
 *     has left the card is NOT born and the page ends before it (`deferred`),
 *     so the next page walks it from a fresh cache and answers as it would
 *     have first;
 *   - a card whose listing printed a name never takes the "Player on every
 *     card" default (`listingNamedPlayer`, product invariant 8), the cameos
 *     still apply (`bornCardPlayers`);
 *   - each printed team resolves as the commit's prelude resolves one
 *     (`resolveCardTeamName`, accepted only `via` the year or when the year
 *     agrees); a team that resolves is the card's team, and only a name that
 *     does not stays a pending team name for the operator (a data claim,
 *     product invariant 8: it holds the set-level team back). With no team
 *     printed the team is the parallel's set-level default, else the NEO-645
 *     fill (the same player's other cards, then his career: `planCardFill`,
 *     behind the commit's own gate; no batch tier, a page has no batch), else
 *     the parallel's "No Team" stamp, or the sport's (NEO-426), when
 *     `noTeamCardVerdict` says so; a BSC-linked card with no team is queued
 *     for its team lookup (`bscTeamLookupOwed`);
 *   - features come from the parallel's snapshot; the card is a card OF the
 *     parallel (`parallelName`);
 *   - `sortOrder` after the parallel's last card; a variation's parent is the
 *     one the action resolved (`resolveVariationParents`), else none.
 *
 * NEO-1107 — a variation born from a row is a rookie card when the plain card
 * it is a variation of is one and both picture the same player(s)
 * (`rookieFromPlainCard`). A card built from a checklist row that says
 * "No Team" takes no team and is confirmed teamless, as the commit does.
 *
 * `canDefer` is false for the first card a page handles: a page that made no
 * progress would be asked again forever, so that card cannot be deferred
 * (the commit's own livelock guard). Its first name to read teams starts on the
 * fresh cache and finishes whole; a name that still comes back unanswered
 * (NEO-873: it did not fit what the card's earlier names left, or its careers
 * alone exceed `NAMESAKE_TEAM_READS_PER_NAME`) has no `playerId` and so stays a
 * pending name for the operator, never a link from a partial read.
 */
async function insertOneBorn(
  ctx: MutationCtx,
  env: CopyPageEnv,
  row: BornArg,
  sortOrder: number,
  ledger: CardCountLedger,
  parentCard: Doc<"cardChecklist"> | undefined,
  canDefer: boolean,
): Promise<BornOutcome> {
  const parentOfBorn = parentCard?._id;
  const { parallelId, parallel, parallelSnapshot } = env;
  const sportId = requireCardSport(await env.parallelSport());
  const cardNumber = row.cardNumber.trim();
  const cardName = row.cardName;

  // The teams the listing prints, bounded and deduped as the commit's
  // `pendingTeamNames` are. The whole list is what the player narrowing reads.
  const printedTeamNames = boundPendingNames(
    Array.from(new Set((row.teams ?? []).map((t) => t.trim()).filter(Boolean))),
    MAX_CARD_TEAMS,
  );

  const printed = bornPrintedNames(row.players);
  const playerIds: Array<Id<"players">> = [];
  const playerLinks: Array<{ playerId: Id<"players">; nameOnCard: string }> = [];
  const resolvedNames: string[] = [];
  const unresolved: string[] = [];
  for (const nameOnCard of printed) {
    const scan = await namesakesForAutoLink(ctx, normalizeEntityName(nameOnCard), sportId);
    // NEO-873 — more than 32 namesakes is never matched (Jason, 2026-12-17):
    // the name stays pending for the operator.
    if (scan.overflow) {
      unresolved.push(nameOnCard);
      continue;
    }
    let matches = scan.players;
    if (matches.length > 1) {
      // The commit's own narrowing, after its exactly-one check (NEO-254).
      const setYear = await bornSetYear(ctx, env);
      const narrowed = await narrowSameNamePlayersByCardYear(ctx, matches, {
        ...(setYear !== undefined ? { cardYear: setYear } : {}),
        cardTeamNames: printedTeamNames,
        teamCache: env.cardYearTeamCache,
        sportId,
      });
      // NEO-296 (audit condition 2), as the commit's prelude: the page's team
      // reads are spent, so this name has no final answer here. End the page
      // before this card; the next one starts it from a fresh cache.
      if (narrowed.transactionBudgetExhausted && canDefer) return { kind: "deferred" };
      if (narrowed.playerId) {
        // NEO-861 — rule 5a / 6b, as the commit prelude traces it: ids only.
        if (narrowed.viaCareerTeam) {
          console.log(
            JSON.stringify({
              msg: "player_narrowed_by_career_team",
              parallelId,
              sportId,
              setYear,
              playerId: narrowed.playerId,
              matchCount: matches.length,
            }),
          );
        }
        matches = matches.filter((p) => p._id === narrowed.playerId);
      }
    }
    if (matches.length === 1) {
      playerIds.push(matches[0]._id);
      playerLinks.push({ playerId: matches[0]._id, nameOnCard });
      resolvedNames.push(matches[0].name);
    } else {
      unresolved.push(nameOnCard);
    }
  }
  const pendingPlayerNames = boundPendingNames(unresolved, MAX_CARD_PLAYERS);
  const listingNamed = listingNamesAPlayer(row.players);

  // Each printed team, as the commit's prelude resolves one (`resolveTeamSilently`):
  // the card rule (the set's year, then the card's players' stints) and the
  // place search; taken only when the year settled it or agrees with the
  // players. The rest stay pending names.
  const resolvedTeamIds: Array<Id<"teams">> = [];
  const resolvedTeamNames: string[] = [];
  const resolvedTeamSplits: ListingTeamSplit[] = [];
  const pendingTeamNames: string[] = [];
  // NEO-591 / NEO-991 — the set's leagues, read once per page and only when a
  // name needs them.
  const setLeagueIds = () =>
    (env.setLeagueIds ??= effectiveSetLeagueIds(ctx, parallelId).then(
      (ids) => new Set<string>(ids),
    ));
  for (const name of printedTeamNames) {
    const setYear = await bornSetYear(ctx, env);
    const pick = await resolveCardTeamName(ctx, sportId, name, setYear, {
      // The players the commit hands over are every one the card names; a card
      // with a name still pending has no complete evidence, so none is given.
      ...(unresolved.length === 0 ? { cardPlayerIds: [playerIds] } : {}),
      placeLeagueIds: setLeagueIds,
      setLeagueIds,
      placeCache: env.placeCache,
    });
    const teamId =
      pick.teamId && (pick.via === "year" || pick.agreesWithYear) ? pick.teamId : null;
    const team = teamId ? await ctx.db.get(teamId) : null;
    if (!team) {
      pendingTeamNames.push(name);
      continue;
    }
    if (resolvedTeamIds.includes(team._id)) continue;
    resolvedTeamIds.push(team._id);
    resolvedTeamNames.push(teamFullName(team));
    const split = await titleSplitOfTeam(ctx, team, env.lookup.leagueCollege);
    if (split) resolvedTeamSplits.push(split);
  }
  const listingNamesATeam = pendingTeamNames.length > 0;

  const ownPlayers =
    playerIds.length > 0
      ? { playerIds, playerLinks, pendingPlayerNames }
      : { pendingPlayerNames };
  const born = bornCardPlayers(
    ownPlayers,
    { playerNames: resolvedNames },
    listingNamed && env.parallelDefaults
      ? { ...env.parallelDefaults, playerId: null, player: null }
      : env.parallelDefaults,
  );

  const teamDefault = defaultTeamOnCardIds(
    {
      teamOnCardIds: resolvedTeamIds.length > 0 ? resolvedTeamIds : undefined,
      pendingTeamNames,
    },
    env.parallelTeamIds && !listingNamesATeam && row.noTeamByUserId === undefined
      ? { teamIds: env.parallelTeamIds }
      : null,
  );
  let teamOnCardIds: Array<Id<"teams">> | undefined = teamDefault.defaulted
    ? teamDefault.ids
    : resolvedTeamIds.length > 0
      ? resolvedTeamIds
      : undefined;
  let teamNames: string[] = teamDefault.defaulted ? env.parallelTeamNames : resolvedTeamNames;
  let teamSplits: ListingTeamSplit[] = teamDefault.defaulted
    ? env.parallelTeamSplits
    : resolvedTeamSplits;

  // NEO-645 (Q1 = A), the commit's own gate: a card still teamless after the
  // set's own default takes the team strict evidence gives it, the player's
  // other cards, else the one team his career gives for the set's year. Not
  // when the listing names a team, a team or player is pending, or the set
  // says "No Team". No batch tier: a page has no batch of cards to read.
  if (
    (teamOnCardIds ?? []).length === 0 &&
    env.parallelNoTeam === undefined &&
    row.noTeamByUserId === undefined &&
    !listingNamesATeam &&
    pendingTeamNames.length === 0 &&
    pendingPlayerNames.length === 0 &&
    playerIds.length > 0
  ) {
    env.careerFill ??= createCareerTeamFill(ctx, {
      selectorOptionId: parallelId,
      cardSport: env.parallelSport,
      setYearOf: () => bornSetYear(ctx, env),
    });
    const { fillTeamRow, careerTeamFor } = env.careerFill;
    const stored: Array<StoredTeamEvidence<Id<"players">, Id<"teams">>> = [];
    for (let at = 0; at < playerIds.length; at += STORED_TEAM_EVIDENCE_PLAYERS_PER_CALL) {
      stored.push(
        ...(await storedTeamEvidenceFor(
          ctx,
          parallelId,
          playerIds.slice(at, at + STORED_TEAM_EVIDENCE_PLAYERS_PER_CALL),
        )),
      );
    }
    const filled = await planCardFill({
      players: playerIds,
      stored,
      career: careerTeamFor,
      maxTeams: MAX_CARD_TEAMS,
    });
    if (filled) {
      const rows: Array<Doc<"teams">> = [];
      for (const teamId of filled.teamIds) {
        const teamRow = await fillTeamRow(teamId);
        if (teamRow) rows.push(teamRow);
      }
      if (rows.length === filled.teamIds.length && rows.length > 0) {
        teamOnCardIds = filled.teamIds;
        teamNames = rows.map((teamRow) => teamFullName(teamRow));
        const filledSplits: ListingTeamSplit[] = [];
        for (const teamRow of rows) {
          const split = await titleSplitOfTeam(ctx, teamRow, env.lookup.leagueCollege);
          if (split) filledSplits.push(split);
        }
        teamSplits = filledSplits;
      }
    }
  }

  // NEO-556 / NEO-426 — "No Team": the parallel's, else the sport's default
  // (every player's home sport flagged, none pending; the default player
  // counts), for a card the above left with no team and no ruling, asked of
  // the card as it will be born.
  const noTeamStamp = await (async () => {
    if (row.noTeamByUserId !== undefined) return stampNoTeam(row.noTeamByUserId, Date.now());
    const verdict = noTeamCardVerdict({
      teamOnCardIds,
      pendingTeamNames,
      teamNoneConfirmedAt: undefined,
      bscTeamName: undefined,
      teamCheckDoneAt: undefined,
      teamCheckOutcome: undefined,
      platformData: row.bsc ? { bsc: { ref: row.bsc.ref } } : {},
    });
    if (verdict.verdict !== "stamp") return undefined;
    const bornPlayers = born.playerIds ?? [];
    const pendingCount = pendingPlayerNames.length;
    const vouchedBy =
      env.parallelNoTeam ??
      (await env.sportNoTeam.defaultFor({ playerIds: bornPlayers, pendingPlayerNameCount: pendingCount }));
    return vouchedBy ? stampNoTeam(vouchedBy.setByUserId, Date.now()) : undefined;
  })();

  // NEO-923 — the chips the new card's name earns (TC: named after its team,
  // STAD: a stadium), read off the row as it is inserted, like `teamCard`.
  // Only a born variation asks: a card that says it is a rookie already does.
  const isRookie =
    row.isRookie === true ||
    (row.isVariation === true &&
      (await rookieFromPlainCard(ctx, env, parentCard, {
        linkedIds: born.playerIds ?? [],
        names: [...(born.playerLinks ?? []).map((l) => l.nameOnCard), ...pendingPlayerNames],
        pending: pendingPlayerNames.length > 0,
      })));
  const bornAutoChips = await autoChipsOfCard(
    ctx,
    {
      cardName,
      linkedPlayerCount: born.playerIds?.length ?? 0,
      pendingPlayerNames,
      teamOnCardIds,
      pendingTeamNames,
    },
    env.autoChipTeams,
  );
  const card: NewCardRow = {
    selectorOptionId: parallelId,
    cardNumber,
    cardName,
    playerIds: born.playerIds,
    playerLinks: born.playerLinks,
    cameos: born.cameos,
    teamOnCardIds,
    // NEO-743 — a card born with a team and no player is a team card, read
    // off the row as it is inserted (its default player and team included).
    // `insertCardRow` and the assessment below both fold it into the chips.
    teamCard: isTeamCardShape({
      players: [...(born.playerIds ?? []), ...pendingPlayerNames],
      teams: [...(teamOnCardIds ?? []), ...pendingTeamNames],
    }),
    autoChips: bornAutoChips,
    printRun: row.printRun,
    // NEO-1107 — the NUM chip says the card is numbered (its run, or its own
    // row's tag); no other chip of a marketplace row is born.
    ...(bornCardPrintRun(row.printRun, parallelSnapshot) !== undefined || row.rowNumbered
      ? { attributes: ["NUM"] }
      : {}),
    ...(isRookie ? { isRookie: true } : {}),
    ...(row.isProspect ? { isProspect: true } : {}),
    unnumberedPrintRun: row.unnumberedPrintRun,
    cardVariation: row.cardVariation,
    ...(row.isVariation === true ? { isVariation: true } : {}),
    // NEO-915 — the tags taken off the name (MGR as the manager claim), born as
    // chips; never the marketplace row's other attributes.
    ...(row.claimedChips && row.claimedChips.length > 0 ? { claimedChips: row.claimedChips } : {}),
    ...(row.isManager === true ? { isManager: true } : {}),
    platformData: env.toStored({
      ...(row.bsc ? { bsc: row.bsc } : {}),
      ...(row.sportlots ? { sportlots: row.sportlots } : {}),
    }),
    pendingPlayerNames,
    ...(listingNamed ? { listingNamedPlayer: true as const } : {}),
    pendingTeamNames,
    sortOrder,
    playerNames: born.playerNames,
    teamNames,
    ...(teamSplits.length > 0 ? { teamSplits } : {}),
    // NEO-591 — both sources printed a number and they differ: both are kept,
    // as the checklist sync keeps them, so Match Cards can say so.
    ...(row.sourceNumbers ? { sourceNumbers: row.sourceNumbers } : {}),
    ...(row.letteredNumber !== undefined ? { letteredNumber: row.letteredNumber } : {}),
    parallelName: parallel.value,
    ...(row.keepSku ? { keepSku: row.keepSku } : {}),
    ...(noTeamStamp || parentOfBorn
      ? {
          carried: {
            ...(noTeamStamp ?? {}),
            ...(parentOfBorn ? { variationOfCardId: parentOfBorn } : {}),
          },
        }
      : {}),
  };
  // NEO-915 — the vocabulary the card's tags are read through, so the check
  // below reads them as `insertCardRow` will (through the same page cache).
  const bornTags = await tagMapForAttributes(ctx, cardTagTokens(card), env.tagCache);
  const bornSet = {
    ...env.set,
    inheritedFeatures: parallelSnapshot,
    ...(bornTags ? { attributeTags: bornTags } : {}),
  };
  // NEO-535 — the title the card is born with, counted when it still fails
  // (over 80 after every cut, or short a first name), as a copy's is: the Card
  // titles dialog's count. No source card, so no hand edit to carry.
  const { assessment } = assessNewCardListing(card, bornSet, {
    playerNames: card.playerNames,
    teamNames: card.teamNames,
    teamSplits: card.teamSplits,
    cameoNames: born.cameos.map((c) => c.name),
    cardName: card.cardName,
    printedPlayerNames: (card.playerLinks ?? []).map((l) => l.nameOnCard),
  });
  const titleFails = !(assessment.fits && !assessment.tidyUp);
  const id = await insertCardRow(
    ctx,
    card,
    bornSet,
    { sport: env.parallelSport, leagueCache: env.leagueCache, captionCache: env.captionCache },
    ledger,
  );
  env.writes +=
    2 +
    (born.playerIds?.length ?? 0) +
    (teamOnCardIds?.length ?? 0) +
    born.cameos.length;
  if (
    bscTeamLookupOwed({
      hasBscRef: row.bsc !== undefined,
      teamOnCardIds,
      teamCheckDoneAt: undefined,
      teamNoneConfirmedAt: noTeamStamp?.teamNoneConfirmedAt,
    })
  ) {
    env.lookupOwed.push(id);
  }
  return {
    kind: "born",
    id,
    label: cardLabel({ cardNumber, cardName, cardVariation: row.cardVariation }),
    titleFails,
  };
}

/**
 * NEO-1052, NEO-1107 — is a born variation a rookie card because the plain card
 * it is a variation of is one? Only when both picture the same player(s): the
 * same linked players when both are wholly linked, else the same printed names.
 * The checklist commit's rule (`lib/picturedPlayers`), read off the parallel's
 * plain card and the card about to be born.
 */
async function rookieFromPlainCard(
  ctx: MutationCtx,
  env: CopyPageEnv,
  parent: Doc<"cardChecklist"> | undefined,
  born: PicturedPlayers,
): Promise<boolean> {
  if (!parent) return false;
  const tags = await tagMapForAttributes(ctx, parent.attributes, env.tagCache);
  if (!hasAttribute(parent.attributes, "RC", tags)) return false;
  const pendingNames = parent.pendingPlayerNames ?? [];
  return picturesSamePlayers(born, {
    linkedIds: parent.playerIds ?? [],
    names: [...(parent.playerLinks ?? []).map((l) => l.nameOnCard), ...pendingNames],
    pending: pendingNames.length > 0,
  });
}

/**
 * NEO-752 — Jason, 2026-12-07: "If there are any listings associated with a
 * card then we should not do a full rebuild, rather we should query all
 * marketplaces and see if there are any additional new cards to add and only
 * add those."
 *
 * One page of the new cards a collected parallel is missing: copies of source
 * cards the parallel lacks (the rebuild's own copy, `insertOneCopy`) and cards
 * born from marketplace rows no source card claims (`insertOneBorn`). Nothing
 * is deleted, re-linked or renamed: the parallel's other cards are not read
 * beyond the idempotency check.
 *
 * Idempotent: a card whose number already holds one of its marketplace refs on
 * the parallel is skipped (`alreadyHere`), so a retried page adds nothing
 * twice. The target and its source are resolved here again and must still be
 * what the action planned from (`changed`, nothing written, otherwise).
 *
 * Send copies or born cards in one call, not both: `processed` counts the
 * copies consumed, then the born cards. A page stops at the same write and
 * read budgets as `insertParallelCardsPage`.
 */
export const insertNewParallelCardsPage = internalMutation({
  args: {
    parallelId: v.id("selectorOptions"),
    sourceId: v.id("selectorOptions"),
    copies: v.array(copyValidator),
    born: v.array(bornValidator),
    remap: v.array(
      v.object({ from: v.id("cardChecklist"), to: v.id("cardChecklist") }),
    ),
    /**
     * NEO-917 — the rebuild's concurrency guard, as `insertParallelCardsPage`'s:
     * the run's first created card, which must still be a card of this parallel.
     * Neither argument (the add-new build): no guard.
     */
    firstCreatedId: v.optional(v.id("cardChecklist")),
    /** NEO-917 — a rebuild that has created nothing yet: the parallel must hold no card. */
    expectEmpty: v.optional(v.literal(true)),
    /** The operator building, for the team lane (as `insertParallelCardsPage`). */
    queuedBy: v.optional(v.string()),
  },
  returns: v.object({
    created: v.array(
      v.object({ from: v.id("cardChecklist"), to: v.id("cardChecklist") }),
    ),
    /** NB display strings (`#142 Aidan Hutchinson`) of the cards born. */
    bornLabels: v.array(v.string()),
    /** The cards born that were sent with a `key`, so a later page can parent a variation to one. */
    bornCreated: v.array(v.object({ key: v.string(), id: v.id("cardChecklist") })),
    /** Cards the parallel already held a ref of (nothing written). */
    alreadyHeld: v.number(),
    missing: v.number(),
    skippedChangedSource: v.number(),
    processed: v.number(),
    changed: v.boolean(),
    titlesToFix: v.number(),
  }),
  handler: async (ctx, args) => {
    const refused = {
      created: [],
      bornLabels: [],
      bornCreated: [],
      alreadyHeld: 0,
      missing: 0,
      skippedChangedSource: 0,
      processed: 0,
      changed: true,
      titlesToFix: 0,
    };
    const parallel = await ctx.db.get(args.parallelId);
    if (!parallel) return refused;
    const resolved = await resolveBuildSource(ctx, parallel);
    if (resolved.status !== "ok" || resolved.source._id !== args.sourceId) {
      console.warn(
        JSON.stringify({ msg: "parallel_new_cards_page_refused", parallelId: args.parallelId }),
      );
      return refused;
    }
    // NEO-917 — the rebuild's guard, before any write: another build got here
    // first when the parallel holds a card this run did not create.
    if (args.expectEmpty === true) {
      const any = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", args.parallelId))
        .first();
      if (any) return refused;
    } else if (args.firstCreatedId !== undefined) {
      const first = await ctx.db.get(args.firstCreatedId);
      if (!first || first.selectorOptionId !== args.parallelId) return refused;
    }
    const env = await openCopyPage(ctx, {
      parallelId: args.parallelId,
      parallel,
      sourceId: args.sourceId,
      sourceRow: resolved.source,
      parallelSnapshot: snapshotForCopies(parallel, resolved.parent),
      remap: args.remap,
      itemCount: args.copies.length + args.born.length,
    });

    const created: Array<{ from: Id<"cardChecklist">; to: Id<"cardChecklist"> }> = [];
    const bornLabels: string[] = [];
    const bornCreated: Array<{ key: string; id: Id<"cardChecklist"> }> = [];
    const bornIdByKey = new Map<string, Id<"cardChecklist">>();
    let alreadyHeld = 0;
    let missing = 0;
    let skippedChangedSource = 0;
    let processed = 0;
    let titlesToFix = 0;
    let full = false;
    for (const copy of args.copies) {
      if (processed > 0 && (await copyPageIsFull(ctx, env))) {
        full = true;
        break;
      }
      processed++;
      const number = copy.cardNumber ?? copy.expect.cardNumber;
      if (
        await parallelHoldsRef(ctx, args.parallelId, number, {
          bsc: copy.bsc?.ref,
          sportlots: copy.sportlots?.ref,
        })
      ) {
        alreadyHeld++;
        continue;
      }
      const done = await insertOneCopy(ctx, env, copy, env.countLedger);
      if (done.kind === "missing") {
        missing++;
        continue;
      }
      if (done.kind === "changed") {
        skippedChangedSource++;
        continue;
      }
      created.push({ from: done.from, to: done.to });
      if (done.titleFails) titlesToFix++;
    }
    if (!full && args.born.length > 0) {
      // After the parallel's last card, one place per card born.
      const last = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option_and_sort", (q) =>
          q.eq("selectorOptionId", args.parallelId),
        )
        .order("desc")
        .first();
      let nextSort = (last?.sortOrder ?? -1) + 1;
      for (const born of args.born) {
        if (
          processed > 0 &&
          ((await copyPageIsFull(ctx, env)) || !(await roomToReadBornCard(ctx, born, env)))
        ) {
          break;
        }
        processed++;
        if (
          await parallelHoldsRef(ctx, args.parallelId, born.cardNumber, {
            bsc: born.bsc?.ref,
            sportlots: born.sportlots?.ref,
          })
        ) {
          alreadyHeld++;
          continue;
        }
        // A variation's parent: one born earlier in this call, else the card
        // the action resolved. Still a card of THIS parallel, or none.
        const parentId =
          (born.variationOfBornKey !== undefined
            ? bornIdByKey.get(born.variationOfBornKey)
            : undefined) ?? born.variationOfCardId;
        const parentRow = parentId ? await ctx.db.get(parentId) : null;
        const made = await insertOneBorn(
          ctx,
          env,
          born,
          nextSort,
          env.countLedger,
          parentRow?.selectorOptionId === args.parallelId ? parentRow : undefined,
          // The page's first card always answers (it would be asked again forever).
          processed > 1,
        );
        if (made.kind === "deferred") {
          // The team reads this transaction may spend are spent: this card is
          // the next page's, from a fresh cache. `processed` points AT it.
          processed--;
          break;
        }
        nextSort++;
        bornLabels.push(made.label);
        if (made.titleFails) titlesToFix++;
        if (born.key !== undefined) {
          bornIdByKey.set(born.key, made.id);
          bornCreated.push({ key: born.key, id: made.id });
        }
      }
    }
    await closeCopyPage(ctx, env, args.queuedBy);
    return {
      created,
      bornLabels,
      bornCreated,
      alreadyHeld,
      missing,
      skippedChangedSource,
      processed,
      changed: false,
      titlesToFix,
    };
  },
});

/** Cards one `attachParallelCardRefs` call patches. */
const ATTACH_REFS_PER_PAGE = 100;

const attachLinkValidator = v.object({
  ref: v.string(),
  setId: v.optional(v.string()),
});

/**
 * NEO-779 — the link mode's attach: the fetched marketplace ref goes onto a
 * card the parallel already holds, on a side where that card has none.
 * Jason: "existing NB cards get the marketplace ids attached; never
 * duplicated, renamed or renumbered." Only `platformData` (and `lastUpdated`)
 * is written; the card's number, name, players and teams are untouched, and
 * nothing is deleted.
 *
 * Idempotent and additive: a card that holds a ref on that side (a retried
 * page, another tab) keeps it, and a card that is not this parallel's is
 * skipped. The slot a ref is filed under is the parallel's own
 * (`resolveCardSlots`, as the copies and born cards are).
 */
export const attachParallelCardRefs = internalMutation({
  args: {
    parallelId: v.id("selectorOptions"),
    links: v.array(
      v.object({
        cardId: v.id("cardChecklist"),
        bsc: v.optional(attachLinkValidator),
        sportlots: v.optional(attachLinkValidator),
      }),
    ),
  },
  returns: v.object({ attached: v.number() }),
  handler: async (ctx, args) => {
    if (args.links.length > ATTACH_REFS_PER_PAGE) {
      throw new ConvexError(
        `attachParallelCardRefs: at most ${ATTACH_REFS_PER_PAGE} cards per call.`,
      );
    }
    const toStored = await resolveCardSlots(ctx, args.parallelId);
    let attached = 0;
    for (const link of args.links) {
      const card = await ctx.db.get(link.cardId);
      if (!card || card.selectorOptionId !== args.parallelId) continue;
      const bsc = card.platformData?.bsc?.ref ? undefined : link.bsc;
      const sportlots = card.platformData?.sportlots?.ref ? undefined : link.sportlots;
      if (!bsc && !sportlots) continue;
      const added = toStored(
        {
          ...(bsc ? { bsc } : {}),
          ...(sportlots ? { sportlots } : {}),
        },
        card.platformData,
      );
      await ctx.db.patch(card._id, {
        platformData: { ...card.platformData, ...added },
        lastUpdated: Date.now(),
      });
      attached++;
    }
    return { attached };
  },
});

// ---------------------------------------------------------------------------
// The build
// ---------------------------------------------------------------------------

type SideCounts = { bsc: number; sportlots: number };
type SideLists = { bsc: string[]; sportlots: string[] };

export type BuildParallelResult = {
  status: "built" | "blocked";
  copied: number;
  notCopied: number;
  unlinked: SideCounts;
  ambiguous: SideCounts;
  sidesFetched: PlatformSide[];
  sidesSkipped: PlatformSide[];
  earlierLinksMissing: SideCounts;
  stillListedNotRelinked: SideCounts;
  legacyLinksRemoved: SideCounts;
  skippedChangedSource: number;
  deletedCount?: number;
  /** NEO-535 — copies whose title still fails: the Card titles dialog's count. */
  titlesToFix?: number;
  extraOnMarketplace: {
    bsc: { count: number; cards: string[] };
    sportlots: { count: number; cards: string[] };
  };
  /**
   * NEO-1107 — the parallel's marketplace cards not built because the set it
   * is built from leaves them out (counted once across sides).
   */
  leftOutOnSource: { count: number; cards: string[] };
  /**
   * NEO-1107 — the marketplaces listed no card, so the whole source was copied
   * with no links.
   */
  copiedUnlisted?: true;
  /**
   * NEO-1107 — with `copiedUnlisted` only: the sides the parallel holds ids on
   * that were not read because they are paused.
   */
  sidesPaused?: PlatformSide[];
  cards: {
    leftOff: string[];
    unlinked: SideLists;
    ambiguous: SideLists;
  };
  rebuilt: boolean;
  blockedReason?: string;
  /**
   * NEO-752 — `addNew` when the parallel held collected cards, so the build
   * only added the cards it was missing (and deleted nothing); `rebuild`
   * otherwise.
   */
  mode?: BuildMode;
  /**
   * The cards this run added (NB display strings, capped): NEO-752, `addNew`;
   * NEO-917, a rebuild's cards born from marketplace rows no source card
   * claimed (absent when there were none).
   */
  added?: { count: number; cards: string[] };
  /**
   * NEO-752 — `addNew` only, per side: marketplace cards the build could not
   * tell were on the parallel (a rival, an ambiguity), left for the operator.
   * Marketplace display strings through `safeMarketplaceText`, as
   * `extraOnMarketplace`.
   */
  ties?: { bsc: { count: number; cards: string[] }; sportlots: { count: number; cards: string[] } };
  /** NEO-752 — `addNew` only, per side: marketplace cards the parallel already holds. */
  alreadyHere?: SideCounts;
};

export type BuildMode = "rebuild" | "addNew";

/** Cards as the BSC checklist adapter returns them — the fields read here. */
type BscChecklistCard = {
  cardNumber: string;
  cardName: string;
  team?: string;
  teams?: string[];
  players?: string[];
  isVariation?: boolean;
  cardVariation?: string;
  /** NEO-714 — the print run that is not serial numbered (BSC's "PR25812"). */
  unnumberedPrintRun?: number;
  /** NEO-915 — the tags taken off the end of the name. */
  nameTags?: string[];
  /** NEO-1107 — the row's tags, read by the linker and the NUM chip. */
  attributes?: string[];
  printRun?: number;
  sportlotsRef?: string;
  cardError?: string;
  autographType?: string;
  platformRef?: string;
  sourceBscSetSlug?: string;
};

/** Cards as the SportLots checklist adapter returns them — the fields read here. */
type SlChecklistCard = {
  cardNumber: string;
  cardName: string;
  team?: string;
  teams?: string[];
  players?: string[];
  isVariation?: boolean;
  cardVariation?: string;
  printRun?: number;
  /** NEO-714 — the print run that is not serial numbered. */
  unnumberedPrintRun?: number;
  /** NEO-915 — the tags taken off the end of the name. */
  nameTags?: string[];
  /** NEO-1107 — the row's tags, read by the linker and the NUM chip. */
  attributes?: string[];
  cardError?: string;
  autographType?: string;
  platformRef?: string;
  sportlotsRef?: string;
};

/**
 * The teams a fetched row prints, as the commit reads them
 * (`teamSources`: `teams`, else the lone `team`). Carried on the fetched card
 * for a card born from it; absent when the row names none.
 */
function printedTeams(c: { team?: string; teams?: string[] }): { teams?: string[] } {
  const names = c.teams?.length ? c.teams : c.team ? [c.team] : [];
  return names.length > 0 ? { teams: names } : {};
}

/** A fetched card plus the row's own facts two "identical" rows must share. */
type FetchedRow = FetchedParallelCard & {
  sportlotsRef?: string;
  cardError?: string;
  autographType?: string;
};

type SideFetch =
  | { ok: true; cards: FetchedRow[] }
  | { ok: false; failure: FetchFailure };

/** NEO-1107 — the row's tags and card-level facts, kept on the fetched card. */
function rowFacts(c: BscChecklistCard | SlChecklistCard): Partial<FetchedRow> {
  return {
    ...(c.attributes?.length ? { attributes: c.attributes } : {}),
    ...(c.printRun !== undefined ? { printRun: c.printRun } : {}),
    ...(c.sportlotsRef ? { sportlotsRef: c.sportlotsRef } : {}),
    ...(c.cardError ? { cardError: c.cardError } : {}),
    ...(c.autographType ? { autographType: c.autographType } : {}),
  };
}

/** One BSC row as the linker reads it; none for a row with no ref. */
function fetchedBscRow(c: BscChecklistCard): FetchedRow[] {
  if (!c.platformRef) return [];
  return [
    {
      ref: c.platformRef,
      ...(c.sourceBscSetSlug ? { setId: c.sourceBscSetSlug } : {}),
      cardNumber: c.cardNumber,
      cardName: c.cardName,
      ...(c.players ? { players: c.players } : {}),
      ...printedTeams(c),
      ...(c.isVariation !== undefined ? { isVariation: c.isVariation } : {}),
      ...(c.cardVariation ? { cardVariation: c.cardVariation } : {}),
      ...(c.unnumberedPrintRun !== undefined
        ? { unnumberedPrintRun: c.unnumberedPrintRun }
        : {}),
      ...(c.nameTags?.length ? { nameTags: c.nameTags } : {}),
      ...rowFacts(c),
    },
  ];
}

/** One SportLots row of `slId`'s list; none for a row with no ref. */
function fetchedSlRow(c: SlChecklistCard, slId: string): FetchedRow[] {
  if (!c.platformRef) return [];
  return [
    {
      ref: c.platformRef,
      setId: slId,
      cardNumber: c.cardNumber,
      cardName: c.cardName,
      ...(c.players ? { players: c.players } : {}),
      ...printedTeams(c),
      ...(c.isVariation !== undefined ? { isVariation: c.isVariation } : {}),
      ...(c.cardVariation ? { cardVariation: c.cardVariation } : {}),
      ...(c.unnumberedPrintRun !== undefined
        ? { unnumberedPrintRun: c.unnumberedPrintRun }
        : {}),
      ...(c.nameTags?.length ? { nameTags: c.nameTags } : {}),
      ...rowFacts(c),
    },
  ];
}

/**
 * NEO-321 follow-up — what one side's fetch reported, for its timing/failure
 * log line. `pages`/`slowestPageMs` come from the adapter when it sends them.
 */
type SideFetchTrace = {
  side: PlatformSide;
  startedAt: number;
  pages: number;
  slowestPageMs: number;
  /** SportLots: marketplace sets this build reads, and how many answered. */
  sets?: number;
  setsOk?: number;
  /** NEO-1107 — set on a read of the SOURCE's own list. */
  list?: "source";
};

/** Adapter result fields this module reads beyond the cards. */
type AdapterOutcome = {
  success: boolean;
  message?: string;
  failure?: FetchFailure;
  pages?: number;
  slowestPageMs?: number;
};

// ---------------------------------------------------------------------------
// Cards born from a marketplace row (NEO-752 add-new; NEO-917 the rebuild too)
// ---------------------------------------------------------------------------

/** A marketplace card's link as the insert pages take it. */
const linkOfFetched = (f: FetchedParallelCard | undefined) =>
  f ? { ref: f.ref, ...(f.setId ? { setId: f.setId } : {}) } : undefined;

/** One born card, drafted from a planned one: the page argument, bar its parent. */
type BornDraft = {
  key: string;
  cardNumber: string;
  cardName: string;
  players: string[];
  teams?: string[];
  sourceNumbers?: SourceNumbers;
  letteredNumber?: string;
  bsc?: { ref: string; setId?: string };
  sportlots?: { ref: string; setId?: string };
  printRun?: number;
  unnumberedPrintRun?: number;
  cardVariation?: string;
  isVariation?: true;
  /** NEO-915 — the tags taken off the name, born as chips (MGR is `isManager` instead). */
  claimedChips?: string[];
  isManager?: true;
  /** NEO-917 — a rebuild only: the SKU of the old card this one clearly replaces. */
  keepSku?: string;
  rowNumbered?: true;
  isRookie?: true;
  isProspect?: true;
  noTeamByUserId?: string;
};

/**
 * Shapes the planned born cards the way the checklist commit would write them:
 * its own name (`bsc.cardName || sl.cardName || "Card #n"`), BSC's players
 * else SportLots', `bsc.teams ?? sl.teams`, both sides' numbers when they
 * differ (NEO-591). A number past `MAX_CARD_NUMBER_LENGTH` is the one value a
 * born row has no bound on (the commit refuses it at its boundary): such a card
 * is returned in `overlong`, not inserted. Variations go after the cards they
 * belong to (`newBorn`).
 */
function shapeBornCards(born: readonly PlannedBorn[]): {
  planned: PlannedBorn[];
  overlong: PlannedBorn[];
  drafts: BornDraft[];
  newBorn: BornDraft[];
} {
  const planned = born.filter((b) => b.cardNumber.length <= MAX_CARD_NUMBER_LENGTH);
  const overlong = born.filter((b) => b.cardNumber.length > MAX_CARD_NUMBER_LENGTH);
  const drafts = planned.map((b, index): BornDraft => {
    const cardName = b.bsc
      ? b.bsc.cardName || b.sportlots?.cardName || `Card #${b.bsc.cardNumber}`
      : b.sportlots!.cardName || `Card #${b.sportlots!.cardNumber}`;
    const players = b.bsc?.players?.length ? b.bsc.players : (b.sportlots?.players ?? []);
    const unnumbered = b.bsc?.unnumberedPrintRun ?? b.sportlots?.unnumberedPrintRun;
    const bornRun = b.sportlots?.printRun ?? validPrintRun(b.bsc?.printRun);
    const variation = b.bsc?.cardVariation ?? b.sportlots?.cardVariation;
    // The commit's `bsc.teams ?? sl.teams`: BSC's, else SportLots'.
    const teams = b.bsc?.teams ?? b.sportlots?.teams ?? [];
    // NEO-915 — the tags taken off the name, from either side, each once.
    // MGR is the manager claim; the rest are claimed chips and tags (CO too).
    const takenTags = [
      ...new Set([...(b.bsc?.nameTags ?? []), ...(b.sportlots?.nameTags ?? [])]),
    ];
    const claimedChips = takenTags.filter((tag) => tag !== "MGR");
    // NEO-591 — both sides printed a number and the text differs.
    const sourceNumbers =
      b.bsc && b.sportlots && printedNumbersDiffer(b.bsc.cardNumber, b.sportlots.cardNumber)
        ? {
            bsc: clipSourceNumber(b.bsc.cardNumber),
            sportlots: clipSourceNumber(b.sportlots.cardNumber),
          }
        : undefined;
    return {
      key: `born-${index}`,
      cardNumber: b.cardNumber,
      cardName,
      players,
      ...(teams.length > 0 ? { teams } : {}),
      ...(sourceNumbers ? { sourceNumbers } : {}),
      ...(b.bsc ? { bsc: linkOfFetched(b.bsc) } : {}),
      ...(b.sportlots ? { sportlots: linkOfFetched(b.sportlots) } : {}),
      // NEO-1107 — SportLots' run, else BSC's.
      ...(bornRun !== undefined ? { printRun: bornRun } : {}),
      ...(hasAttribute(b.bsc?.attributes, "NUM") || hasAttribute(b.sportlots?.attributes, "NUM")
        ? { rowNumbered: true as const }
        : {}),
      ...(unnumbered !== undefined ? { unnumberedPrintRun: unnumbered } : {}),
      ...(variation ? { cardVariation: variation } : {}),
      ...(claimedChips.length > 0 ? { claimedChips } : {}),
      ...(takenTags.includes("MGR") ? { isManager: true as const } : {}),
      ...((b.bsc?.isVariation ?? b.sportlots?.isVariation) === true
        ? { isVariation: true as const }
        : {}),
    };
  });
  return { planned, overlong, drafts, newBorn: variationsLast(drafts) };
}

/** Cards before the variations of them, otherwise in their own order. */
function variationsLast(drafts: readonly BornDraft[]): BornDraft[] {
  return [...drafts].sort(
    (a, b) => (a.isVariation === true ? 1 : 0) - (b.isVariation === true ? 1 : 0),
  );
}

/**
 * NEO-1107 — a card built from a row of the parallel's own checklist section,
 * unlinked: read as the checklist commit reads a card only the checklist lists
 * (`checklistOnlyCard`).
 */
function sectionDraft(
  row: PublishedChecklistStoredRow,
  card: SectionCard,
  resolveText: (text: string) => readonly string[] | null,
  resolvePlace: (text: string) => string | null,
  adminId: string,
): BornDraft {
  const made = checklistOnlyCard(row, resolveText, resolvePlace);
  const printRun = validPrintRun(row.printRun);
  return {
    key: `section-${card.index}`,
    cardNumber: made.cardNumber,
    cardName: made.cardName,
    players: made.players ?? [],
    ...(made.teams?.length ? { teams: made.teams } : {}),
    ...(printRun !== undefined ? { printRun } : {}),
    ...(made.unnumberedPrintRun !== undefined
      ? { unnumberedPrintRun: made.unnumberedPrintRun }
      : {}),
    ...(card.cardVariation ? { cardVariation: card.cardVariation } : {}),
    ...(card.isVariation ? { isVariation: true as const } : {}),
    ...(made.claimedChips?.length ? { claimedChips: made.claimedChips } : {}),
    ...(made.isManager ? { isManager: true as const } : {}),
    ...(made.isRookie ? { isRookie: true as const } : {}),
    ...(made.isProspect ? { isProspect: true as const } : {}),
    ...(hasAttribute(card.attributes, "NUM") ? { rowNumbered: true as const } : {}),
    ...(checklistClaimsNoTeam(made) ? { noTeamByUserId: adminId } : {}),
  };
}

/** The marketplace set a card came from: the key a variation's parent is looked up within. */
function bornSetKeyOf(link?: { setId?: string }, other?: { setId?: string }): string {
  return link?.setId ?? other?.setId ?? "unattributed";
}

/** One card a born variation's parent may be, as the commit's finalize reads it. */
type BornParentRow = {
  cardNumber: string;
  cardName: string;
  players: readonly string[];
  isVariation: boolean;
  variationLabel?: string;
  setKey: string;
};

/** A born variation's parent: a card held (index), a copy this run adds (index) or another born card. */
type BornParentIndex = { held?: number; copy?: number; bornKey?: string };

/** A born variation's parent as an id the insert page can use. */
type BornParentId = {
  cardId?: Id<"cardChecklist">;
  copiedFrom?: Id<"cardChecklist">;
  bornKey?: string;
};

/**
 * NEO-1107 — a variation's regular card by number, capitals aside, and name.
 * Two people's numbers can differ only in capitals ("SA-JD" Jo Dane, "SA-Jd" Jim
 * Dodd), so it is the only one naming the variation's player(s). Any other several ("11", "11a") are left to
 * `resolveVariationParents`. Takes and returns positions in `rows`.
 */
function ownRegularCards(
  rows: readonly BornParentRow[],
  nameTags: NameTagSet,
): (variation: number) => number | undefined {
  const stemOf = (row: BornParentRow) => cardNumberStem(row.cardNumber.toUpperCase());
  const asRow = (row: BornParentRow): FetchedParallelCard => ({
    ref: "",
    cardNumber: row.cardNumber,
    cardName: row.cardName,
    players: [...row.players],
  });
  const regular = new Map<string, number[]>();
  rows.forEach((row, i) => {
    if (row.isVariation) return;
    const on = regular.get(stemOf(row));
    if (on) on.push(i);
    else regular.set(stemOf(row), [i]);
  });
  const finders = new Map<string, ReturnType<typeof sameWhoFinder>>();
  return (variation) => {
    const stem = stemOf(rows[variation]);
    const on = regular.get(stem) ?? [];
    const spelled = new Set(on.map((i) => rows[i].cardNumber.trim()));
    if (on.length > 1 && spelled.size === new Set([...spelled].map((n) => n.toUpperCase())).size) {
      return undefined;
    }
    let sameWho = finders.get(stem);
    if (!sameWho) {
      sameWho = sameWhoFinder(on.map((i) => rowAsCard(asRow(rows[i]), String(i))), nameTags);
      finders.set(stem, sameWho);
    }
    const hits = new Set(sameWho(asRow(rows[variation])).flat());
    return hits.size === 1 ? on[[...hits][0]] : undefined;
  };
}

/**
 * A born variation's parent: the checklist commit's own finalize
 * (`resolveVariationParents`, grouped by number stem, exactly one
 * non-variation card in the group) over the cards the parallel holds, the
 * copies this run adds and the cards born. As the commit runs it PER
 * MARKETPLACE SET (a stem is only sound within one marketplace set: across two,
 * one set's #29 variation would link to another's #29), the rows are
 * partitioned by the set each came from (`bornSetKeyOf`); indices stay global.
 * A stem with none or several is left without a parent. Parents are born
 * before their variations. A rebuild holds no cards (the old ones are gone),
 * so it passes `held: []`.
 */
function bornParentsOf(
  shaped: { planned: readonly PlannedBorn[]; drafts: readonly BornDraft[] },
  held: readonly BornParentRow[],
  copies: readonly BornParentRow[],
  nameTags: NameTagSet,
): Map<string, BornParentIndex> {
  const parents = new Map<string, BornParentIndex>();
  const { planned, drafts } = shaped;
  if (!drafts.some((b) => b.isVariation === true)) return parents;
  // `drafts` is `planned` in order, so the sets line up by index.
  const rows: BornParentRow[] = [
    ...held,
    ...copies,
    ...drafts.map((b, j) => ({
      cardNumber: b.cardNumber,
      cardName: b.cardName,
      players: b.players,
      isVariation: b.isVariation === true,
      variationLabel: b.cardVariation,
      setKey: bornSetKeyOf(planned[j].bsc, planned[j].sportlots),
    })),
  ];
  const partitions = new Map<string, number[]>();
  rows.forEach((row, i) => {
    const bucket = partitions.get(row.setKey);
    if (bucket) bucket.push(i);
    else partitions.set(row.setKey, [i]);
  });
  const parentByIndex = new Map<number, number>();
  for (const indices of partitions.values()) {
    const resolve = (spelled: (number: string) => string) =>
      resolveVariationParents(
        indices.map((i) => ({
          cardNumber: spelled(rows[i].cardNumber),
          isVariation: rows[i].isVariation,
          variationLabel: rows[i].variationLabel,
        })),
      ).parentByIndex;
    // The one regular card on the number. Where capitals differ (a copy may have
    // taken the checklist's, NEO-1109), the player's own, else the one spelled
    // the same.
    const folded = resolve((number) => number.toUpperCase());
    const asSpelled = resolve((number) => number);
    const ownRegularCard = ownRegularCards(indices.map((i) => rows[i]), nameTags);
    indices.forEach((i, at) => {
      if (!rows[i].isVariation) return;
      const only = folded.get(at);
      const parent =
        only !== undefined && only === asSpelled.get(at)
          ? only
          : (ownRegularCard(at) ?? asSpelled.get(at));
      if (parent !== undefined) parentByIndex.set(i, indices[parent]);
    });
  }
  drafts.forEach((b, j) => {
    if (b.isVariation !== true) return;
    const parentIndex = parentByIndex.get(held.length + copies.length + j);
    if (parentIndex === undefined) return;
    if (parentIndex < held.length) {
      parents.set(b.key, { held: parentIndex });
    } else if (parentIndex < held.length + copies.length) {
      parents.set(b.key, { copy: parentIndex - held.length });
    } else {
      parents.set(b.key, { bornKey: drafts[parentIndex - held.length - copies.length].key });
    }
  });
  return parents;
}

/**
 * Inserts the born cards in pages (`insertNewParallelCardsPage`), parents
 * before their variations. A parent born on an earlier page is a card by now
 * (`bornIdByKey`); one copied this run is `newIdOf`'s. A page may stop early on
 * its budgets; the next starts where it stopped (`processed`).
 *
 * `guard` is the rebuild's own: every page requires the run's first created
 * card (`firstCreatedId`) to still exist on the parallel, or, while the run
 * has created none, requires the parallel to hold no card, so a second build
 * that got there first is `changed` and nothing is written. The add-new build
 * passes none.
 */
async function insertBornCards(
  ctx: Pick<ActionCtx, "runMutation">,
  args: {
    parallelId: Id<"selectorOptions">;
    sourceId: Id<"selectorOptions">;
    newBorn: readonly BornDraft[];
    parentOfBorn: ReadonlyMap<string, BornParentId>;
    newIdOf: ReadonlyMap<string, Id<"cardChecklist">>;
    queuedBy: { queuedBy?: string };
    guard?: { firstCreatedId?: Id<"cardChecklist"> };
  },
): Promise<{
  changed: boolean;
  labels: string[];
  titlesToFix: number;
  createdKeys: Set<string>;
  firstCreatedId?: Id<"cardChecklist">;
}> {
  const labels: string[] = [];
  const createdKeys = new Set<string>();
  const bornIdByKey = new Map<string, Id<"cardChecklist">>();
  let titlesToFix = 0;
  let firstCreatedId = args.guard?.firstCreatedId;
  for (let i = 0; i < args.newBorn.length; ) {
    const guard = args.guard
      ? firstCreatedId
        ? { firstCreatedId }
        : { expectEmpty: true as const }
      : {};
    const page = await ctx.runMutation(
      internal.parallelChecklistBuild.insertNewParallelCardsPage,
      {
        parallelId: args.parallelId,
        sourceId: args.sourceId,
        copies: [],
        born: args.newBorn.slice(i, i + BORN_CARDS_PER_PAGE).map((b) => {
          const { isVariation, ...rest } = b;
          const parent = args.parentOfBorn.get(b.key);
          // A parent born on an earlier page is a card by now.
          const parentId =
            parent?.cardId ??
            (parent?.copiedFrom ? args.newIdOf.get(parent.copiedFrom) : undefined) ??
            (parent?.bornKey ? bornIdByKey.get(parent.bornKey) : undefined);
          return {
            ...rest,
            ...(isVariation === true ? { isVariation } : {}),
            ...(parentId ? { variationOfCardId: parentId } : {}),
            ...(parent?.bornKey && !parentId ? { variationOfBornKey: parent.bornKey } : {}),
          };
        }),
        remap: [],
        ...guard,
        ...args.queuedBy,
      },
    );
    if (page.changed) return { changed: true, labels, titlesToFix, createdKeys, firstCreatedId };
    labels.push(...page.bornLabels.map(safeMarketplaceText));
    for (const { key, id } of page.bornCreated) {
      bornIdByKey.set(key, id);
      createdKeys.add(key);
      firstCreatedId ??= id;
    }
    titlesToFix += page.titlesToFix;
    i += Math.max(1, page.processed);
  }
  return { changed: false, labels, titlesToFix, createdKeys, firstCreatedId };
}

const extraValidator = v.object({
  count: v.number(),
  cards: v.array(v.string()),
});

export const buildParallelChecklist = action({
  args: {
    parallelId: v.id("selectorOptions"),
    /**
     * PR 451 (NEO-487) — the client's run key for "Waiting on
     * BuySportsCards…" (`marketplaceWaits.forRun`). Passed to the BSC fetch;
     * absent, nothing is written.
     */
    waitKey: v.optional(v.string()),
    /**
     * NEO-752 — set by a caller that asked for an add-only check (the button
     * said "Check for new cards"). The server still decides the mode, but when
     * nothing is collected any more it stops, writing nothing, instead of
     * turning that check into a replacement the operator never confirmed.
     */
    expectMode: v.optional(v.literal("addNew")),
    /**
     * NEO-779 — link mode, sent by the Set Up wizard when the checklist is the
     * set's own NB cards (the Set Builder never sends it). Jason: "in place of
     * the uploaded checklist the checklist would pull from what exists in
     * Neon Binder ... This would then run the same matching rules as the
     * wizard does today." A parallel that holds cards takes the add-only
     * path (`addNew`), collected or not, and is never rebuilt or deleted from;
     * a fetched card that pairs exactly once with a parallel card holding no
     * ref on that side is attached to it. An empty parallel builds as today.
     */
    linkExisting: v.optional(v.literal(true)),
  },
  returns: v.object({
    status: v.union(v.literal("built"), v.literal("blocked")),
    /** Insert cards copied onto the parallel (linked on at least one side). */
    copied: v.number(),
    /** Insert cards left off: linked on no side (J2), or changed mid-build. */
    notCopied: v.number(),
    /** Per fetched side: COPIED cards with no card on that side. */
    unlinked: sideCountsValidator,
    /**
     * Per fetched side: insert cards that matched more than one card there
     * (or one card another insert card also matched), so were not linked on
     * it. Overlaps `notCopied` for a card ambiguous on every side.
     */
    ambiguous: sideCountsValidator,
    sidesFetched: v.array(platformSideValidator),
    sidesSkipped: v.array(platformSideValidator),
    /**
     * Per side the parallel owns: links the old cards held that the
     * marketplace no longer lists (invariant 5's "no longer returns it").
     */
    earlierLinksMissing: sideCountsValidator,
    /**
     * Per side the parallel owns: links the old cards held that the
     * marketplace STILL lists but no copy was re-linked to (the insert card
     * matched nothing, or more than one, and no earlier link broke the tie).
     */
    stillListedNotRelinked: sideCountsValidator,
    /**
     * Per side the parallel does NOT own: links the old cards carried anyway —
     * the pre-NEO-312 inheritance bug, pointing at the insert's cards. Removed
     * with the old cards and never re-created.
     */
    legacyLinksRemoved: sideCountsValidator,
    /** Insert cards edited or removed after they were linked; left off. */
    skippedChangedSource: v.number(),
    /** Old cards deleted — present on a block that fired mid-delete. */
    deletedCount: v.optional(v.number()),
    /**
     * NEO-535 — copies born with a title that still fails (over 80 after
     * every cut, or short a first name, with no hand edit on the source to
     * carry). Present on a build; the client offers the Card titles dialog
     * when it is above zero.
     */
    titlesToFix: v.optional(v.number()),
    /**
     * Per fetched side: the parallel's marketplace cards no insert card
     * matched AND the build did not keep as cards of the parallel (NEO-917: a
     * rival across sides, a number too long to store, a card a number ending
     * could not settle). The count is exact; `cards` names at most
     * `MAX_LISTED_CARDS`.
     *
     * One of two places a marketplace's display string (its number and name,
     * passed through `safeMarketplaceText`) is returned to a client; the other
     * is `ties.cards` below (NEO-752, capped at `MAX_LISTED_CARDS` too). The
     * caller is an admin, and the string says what to add by hand — there is
     * no NB card to name it by, because that is the point of the list.
     */
    extraOnMarketplace: v.object({
      bsc: extraValidator,
      sportlots: extraValidator,
    }),
    /**
     * NEO-1107 — cards the parallel's marketplace lists that the set it is
     * built from leaves out, so they were not built. Names as
     * `extraOnMarketplace`'s: `safeMarketplaceText`, capped, to an admin.
     */
    leftOutOnSource: extraValidator,
    /** NEO-1107 — no marketplace listed a card, so the source was copied unlinked. */
    copiedUnlisted: v.optional(v.literal(true)),
    /** NEO-1107 — with `copiedUnlisted`: the parallel's sides that are paused, so were not read. */
    sidesPaused: v.optional(v.array(platformSideValidator)),
    /**
     * Which insert cards landed in each bucket, as NB display strings
     * (`cardLabel`), at most `MAX_LISTED_CARDS` each. No marketplace ref or
     * string.
     */
    cards: v.object({
      leftOff: v.array(v.string()),
      unlinked: sideCardListsValidator,
      ambiguous: sideCardListsValidator,
    }),
    /** The parallel had cards, and they were replaced. */
    rebuilt: v.boolean(),
    blockedReason: v.optional(v.string()),
    /**
     * NEO-752 — what the build did: `rebuild` (the cards were replaced) or
     * `addNew` (a collector owns one, so only the missing cards were added).
     * The fields below are set for `addNew` only.
     */
    mode: v.optional(v.union(v.literal("rebuild"), v.literal("addNew"))),
    /** The cards added: how many, and which (at most `MAX_LISTED_CARDS`). */
    added: v.optional(extraValidator),
    /**
     * Per side: marketplace cards left for the operator (a rival or a tie).
     * `cards` is a marketplace display string returned to the client
     * (`#142 Aidan Hutchinson`), at most `MAX_LISTED_CARDS`, each passed
     * through `safeMarketplaceText`: the same disclosure as
     * `extraOnMarketplace`, to the same admin.
     */
    ties: v.optional(
      v.object({ bsc: extraValidator, sportlots: extraValidator }),
    ),
    /** Per side: marketplace cards the parallel already holds. */
    alreadyHere: v.optional(sideCountsValidator),
  }),
  handler: async (ctx, args): Promise<BuildParallelResult> => {
    const adminId = await requireAdmin(ctx);
    if (args.waitKey !== undefined && !isValidWaitKey(args.waitKey)) {
      throw new ConvexError("buildParallelChecklist: waitKey must be 1-64 letters, digits, _ or -.");
    }
    const startedAt = Date.now();
    const zero = (): SideCounts => ({ bsc: 0, sportlots: 0 });
    const emptyLists = (): SideLists => ({ bsc: [], sportlots: [] });

    const context = await ctx.runQuery(
      internal.parallelChecklistBuild.loadParallelBuildContext,
      { parallelId: args.parallelId },
    );
    const sourceKind = context.sourceKind;
    // Judged once the plan is known; a block before that skipped nothing.
    let skipped: PlatformSide[] = [];
    // NEO-752 — decided by the block check: a collected card means add only.
    let mode: BuildMode = "rebuild";
    // NEO-1107 — known once the lists are read; every answer after that says it.
    let leftOutOnSource: { count: number; cards: string[] } = { count: 0, cards: [] };

    const blocked = (
      blockedReason: string,
      extra: {
        sidesFetched?: PlatformSide[];
        deletedCount?: number;
        earlierLinksMissing?: SideCounts;
        stillListedNotRelinked?: SideCounts;
        legacyLinksRemoved?: SideCounts;
        /** NEO-1107 — `BLOCKED_NOTHING_BUILT` only: what was read and not built. */
        notCopied?: number;
        leftOff?: string[];
        extraOnMarketplace?: BuildParallelResult["extraOnMarketplace"];
      } = {},
    ): BuildParallelResult => {
      const result: BuildParallelResult = {
        status: "blocked",
        copied: 0,
        notCopied: extra.notCopied ?? 0,
        unlinked: zero(),
        ambiguous: zero(),
        sidesFetched: extra.sidesFetched ?? [],
        sidesSkipped: skipped,
        earlierLinksMissing: extra.earlierLinksMissing ?? zero(),
        stillListedNotRelinked: extra.stillListedNotRelinked ?? zero(),
        legacyLinksRemoved: extra.legacyLinksRemoved ?? zero(),
        skippedChangedSource: 0,
        ...(extra.deletedCount !== undefined
          ? { deletedCount: extra.deletedCount }
          : {}),
        extraOnMarketplace: extra.extraOnMarketplace ?? {
          bsc: { count: 0, cards: [] },
          sportlots: { count: 0, cards: [] },
        },
        leftOutOnSource,
        cards: { leftOff: extra.leftOff ?? [], unlinked: emptyLists(), ambiguous: emptyLists() },
        rebuilt: false,
        blockedReason,
        mode,
      };
      logBuild(args.parallelId, sourceKind, result, startedAt);
      return result;
    };

    // NEO-321 — a base parallel in a set with no single Base: nothing to copy.
    if (!("sourceId" in context)) return blocked(context.blockedReason);
    const plan = context;
    const toFetch = SIDES.filter((side) => plan.fetch[side]);
    skipped = SIDES.filter((side) => !plan.fetch[side]);

    for (const side of skipped) {
      console.log(
        `[buildParallelChecklist] ${side} skipped — missing=${plan.missing[side]}`,
      );
    }

    // NEO-496 — paused / out-of-reach sides and over-cap links, judged by the
    // one function the list query also reads. A parallel with no ids of its
    // own on either side (NQ2) passes: an unlinked copy, no marketplace asked.
    const planBlock = sidePlanBlockReason(plan);
    if (planBlock) return blocked(planBlock);
    // NEO-321 — nothing to copy: refused before the review-state clear (a
    // write) and before any marketplace is asked. Inserts included.
    if (!plan.sourceHasCards) {
      return blocked(blockedSourceHasNoCards(plan.sourceValue));
    }

    // ── 2. blocks, before any marketplace is asked ──────────────────────────
    // A parallel no longer uses candidates or the entity review, so review
    // state left on it is abandoned and is cleared here; only a live session
    // (another window, an old tab) blocks.
    const review = await clearStaleReviewState(ctx, args.parallelId);
    if (review.live) return blocked(BLOCKED_REVIEW_OPEN);
    const existing = await checkBlocks(ctx, args.parallelId);
    // NEO-779 — link mode over a parallel that holds cards only adds and links
    // (nothing is deleted), so a scan or a cross-listing beside its cards is no
    // block, as beside a collected card (NEO-752). A live review still blocks.
    // NEO-779 (S1, P-A) — the client's flag is a request; the SERVER's latch
    // decides. Link mode is the wizard's flag AND a Set Up run latched
    // `linking` AND a parallel that holds cards. Without the flag (the Set
    // Builder) the build is exactly production's, even on a latched set.
    const linkMode =
      args.linkExisting === true &&
      existing.cards > 0 &&
      (await ctx.runQuery(internal.checklistCandidates.setRunIsLinkingForRow, {
        selectorOptionId: args.parallelId,
      }));
    if (
      existing.blockedReason &&
      !(linkMode && existing.blockedReason !== BLOCKED_REVIEW_OPEN)
    ) {
      return blocked(existing.blockedReason);
    }
    // NEO-752 — Jason, 2026-12-07: "If there are cards in collection/inventories
    // then we should only look for new cards." The trigger is the block check's
    // own (a collector owns a copy of one of the cards): nothing is deleted.
    if (existing.collected || linkMode) mode = "addNew";
    // The caller asked for an add-only check and nothing is collected now (the
    // copies were removed since the button looked): a replacement was never
    // confirmed, so none is run.
    if (args.expectMode === "addNew" && mode !== "addNew") {
      return blocked(BLOCKED_CHANGED_NOTHING_CLEARED);
    }
    const addOnly = mode === "addNew";

    const old = await loadCardsPaged((cursor) =>
      ctx.runQuery(internal.parallelChecklistBuild.loadParallelCardsForLink, {
        parallelId: args.parallelId,
        cursor,
      }),
    );
    if (old.overLimit) return blocked(BLOCKED_PARALLEL_TOO_MANY_CARDS);
    const oldRefOf = (
      card: (typeof old.cards)[number],
      side: PlatformSide,
    ): string | undefined => (side === "bsc" ? card.bscRef : card.slRef);

    // NEO-496 (NQ2) and Security 1 — an unlinked copy never replaces linked
    // cards, and a side it cannot ask never drops the old cards' links there.
    // The same function the list query reads, over EVERY old card here.
    // NEO-752 — a build that only adds cards drops no link, so it asks neither.
    const oldLinksBlock = addOnly
      ? undefined
      : oldLinksBlockReason(plan, {
          bsc: old.cards.some((card) => oldRefOf(card, "bsc")),
          sportlots: old.cards.some((card) => oldRefOf(card, "sportlots")),
        });
    if (oldLinksBlock) return blocked(oldLinksBlock);

    const insertCards = await loadCardsPaged((cursor) =>
      ctx.runQuery(internal.parallelChecklistBuild.loadInsertCardsForLink, {
        sourceId: plan.sourceId,
        cursor,
      }),
    );
    if (insertCards.overLimit) return blocked(BLOCKED_TOO_MANY_CARDS);
    // NEO-645 (J3, Q4), NEO-661 — the server's half of "hold the parallels back
    // while any card is pink or still waiting on its team lookup" (the client
    // gate is the other half). Pink wins when both hold.
    if (insertCards.cards.some((c) => c.pink === true)) return blocked(BLOCKED_SOURCE_NOT_TIDY);
    if (insertCards.cards.some((c) => c.awaitingLookup === true)) {
      return blocked(BLOCKED_SOURCE_LOOKING_UP_TEAMS);
    }

    // ── 3. fetch every side before anything is touched ──────────────────────
    // NEO-321 follow-up — every side ends in exactly one log line,
    // `parallel_fetch_ok` or `parallel_fetch_failed`, with its timing.
    const sideFailed = (
      trace: SideFetchTrace,
      failure: FetchFailure,
      message: string | undefined,
      threw: boolean,
    ): SideFetch => {
      logSideFetchFailed(args.parallelId, sourceKind, trace, failure, message, threw);
      return { ok: false, failure };
    };
    /** Adds one adapter call's pages to the side's trace. */
    const tally = (trace: SideFetchTrace, result: AdapterOutcome): void => {
      if (result.pages !== undefined) trace.pages += result.pages;
      if (result.slowestPageMs !== undefined) {
        trace.slowestPageMs = Math.max(trace.slowestPageMs, result.slowestPageMs);
      }
    };
    /** The adapter's structured reason, else one read off its message. */
    const failureOf = (result: AdapterOutcome): FetchFailure =>
      result.failure ?? failureFromMessage(result.message);
    const fromThrow = (err: unknown): { failure: FetchFailure; message: string } => {
      const message =
        err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      return { failure: failureFromMessage(message), message };
    };

    // One request per list: the parallel's own, and (NEO-1107) the source's.
    const fetchBscList = async (
      request: {
        filters: Record<string, string[]>;
        sourceFacet?: typeof plan.bscSourceFacet;
      },
      list?: "source",
    ): Promise<SideFetch> => {
      const trace: SideFetchTrace = {
        side: "bsc",
        startedAt: Date.now(),
        pages: 0,
        slowestPageMs: 0,
        ...(list ? { list } : {}),
      };
      try {
        const result = await ctx.runAction(
          api.adapters.buysportscards.fetchBscChecklist,
          {
            // Telemetry only in the adapter; no NB value is sent.
            parentFilters: {},
            facetFilters: request.filters,
            ...(request.sourceFacet ? { sourceFacet: request.sourceFacet } : {}),
            ...(args.waitKey !== undefined ? { waitKey: args.waitKey } : {}),
            ...(plan.cacheSetId ? { cacheSetId: plan.cacheSetId } : {}),
          },
        );
        tally(trace, result);
        if (!result.success) {
          return sideFailed(trace, failureOf(result), result.message, false);
        }
        const cards: BscChecklistCard[] = result.cards;
        const bscCards = cards.flatMap(fetchedBscRow);
        logSideFetchOk(args.parallelId, sourceKind, trace, bscCards.length);
        return { ok: true, cards: bscCards };
      } catch (err) {
        console.error(
          `[buildParallelChecklist] bsc fetch threw: ${err instanceof Error ? err.name : "unknown"}`,
        );
        const thrown = fromThrow(err);
        return sideFailed(trace, thrown.failure, thrown.message, true);
      }
    };
    const fetchSlList = async (
      slIds: readonly string[],
      list?: "source",
    ): Promise<SideFetch> => {
      const cards: FetchedRow[] = [];
      const trace: SideFetchTrace = {
        side: "sportlots",
        startedAt: Date.now(),
        pages: 0,
        slowestPageMs: 0,
        sets: slIds.length,
        setsOk: 0,
        ...(list ? { list } : {}),
      };
      for (const slId of slIds) {
        try {
          const result = await ctx.runAction(
            api.adapters.sportlots.fetchSportLotsChecklist,
            // The row's own set id, at the parallel level, and nothing else:
            // no ancestor id and no NB name can reach `selset`. The source's
            // list is read under its set's Set Up run, as its own fetch is.
            {
              parentFilters: {},
              platformFilters: { parallel: slId },
              ...(list && plan.cacheSetId ? { cacheSetId: plan.cacheSetId } : {}),
            },
          );
          tally(trace, result);
          if (!result.success) {
            return sideFailed(trace, failureOf(result), result.message, false);
          }
          trace.setsOk = (trace.setsOk ?? 0) + 1;
          const slCards: SlChecklistCard[] = result.cards;
          cards.push(...slCards.flatMap((c) => fetchedSlRow(c, slId)));
        } catch (err) {
          console.error(
            `[buildParallelChecklist] sportlots fetch threw: ${err instanceof Error ? err.name : "unknown"}`,
          );
          const thrown = fromThrow(err);
          return sideFailed(trace, thrown.failure, thrown.message, true);
        }
      }
      logSideFetchOk(args.parallelId, sourceKind, trace, cards.length);
      return { ok: true, cards };
    };

    const fetched: Partial<Record<PlatformSide, SideFetch>> = {};
    const [bscFetch, slFetch] = await Promise.all([
      plan.fetch.bsc
        ? fetchBscList({ filters: plan.bscFilters, sourceFacet: plan.bscSourceFacet })
        : Promise.resolve(undefined),
      plan.fetch.sportlots ? fetchSlList(plan.slIds) : Promise.resolve(undefined),
    ]);
    if (bscFetch) fetched.bsc = bscFetch;
    if (slFetch) fetched.sportlots = slFetch;
    const answered = SIDES.filter((side) => fetched[side]?.ok);
    for (const side of toFetch) {
      const got = fetched[side];
      if (!got?.ok) {
        return blocked(blockedSideFailed(side, got?.failure.kind), {
          sidesFetched: answered,
        });
      }
    }
    // The list as the marketplace gave it: what "no longer listed" reads.
    const rawCards = (side: PlatformSide): FetchedRow[] => {
      const got = fetched[side];
      return got?.ok ? got.cards : [];
    };

    // ── 4. link and decide the copies ───────────────────────────────────────
    // NEO-915: the tags a name's end may hold, one read for every name compared below.
    const nameTags = await readNameTagsForAction(ctx);
    const linkable: LinkableNbCard[] = insertCards.cards.map((c) => ({
      id: c._id,
      cardNumber: c.cardNumber,
      cardName: c.cardName,
      namesOnCard: c.namesOnCard,
      isTeamCard: c.isTeamCard,
      isVariation: c.isVariation,
      ...(c.cardVariation ? { cardVariation: c.cardVariation } : {}),
      ...(c.attributes ? { attributes: c.attributes } : {}),
    }));
    const storedLinkable = old.cards.map((c) => ({
      id: c._id as string,
      cardNumber: c.cardNumber,
      cardName: c.cardName,
      namesOnCard: c.namesOnCard,
      isTeamCard: c.isTeamCard,
      isVariation: c.isVariation,
      ...(c.cardVariation ? { cardVariation: c.cardVariation } : {}),
      ...(c.attributes ? { attributes: c.attributes } : {}),
      ...(c.bscRef ? { bscRef: c.bscRef } : {}),
      ...(c.slRef ? { slRef: c.slRef } : {}),
      ...(c.sourceNumbers ? { sourceNumbers: c.sourceNumbers } : {}),
      ...(c.letteredNumber !== undefined ? { letteredNumber: c.letteredNumber } : {}),
    }));
    // NEO-1107 — an add-only run keeps these cards, so it reads a lettered one
    // under the number its source printed: to pair, to say it is already here
    // and to withhold. A rebuild replaces them and reads them as stored.
    const oldLinkable = addOnly ? heldAsPrinted(storedLinkable) : storedLinkable;
    // Each old card's key, once — every lookup below goes through it.
    const oldKeys = oldLinkable.map((c) => cardKey(c, nameTags));
    const sourceRefOf = (
      card: (typeof insertCards.cards)[number],
      side: PlatformSide,
    ): string | undefined => (side === "bsc" ? card.bscRef : card.slRef);
    // NEO-1107 — a source card's variation name is a side's own only where it
    // holds a ref there (`LinkOptions.variationNamesFrom`).
    const namedBy = (side: PlatformSide): ReadonlySet<string> =>
      new Set(insertCards.cards.flatMap((c) => (sourceRefOf(c, side) ? [c._id as string] : [])));
    const prefixes = { nb: plan.sourcePrefix, fetched: plan.parallelPrefix };
    const parallelPrefixes = { nb: plan.parallelPrefix, fetched: plan.parallelPrefix };

    // NEO-1107 — a list that prints one card twice is one row before linking.
    const rows: Record<PlatformSide, FetchedRow[]> = { bsc: [], sportlots: [] };
    const collapsed = zero();
    for (const side of toFetch) {
      const result = collapseIdenticalRows(rawCards(side), (row) => row, {
        heldRefs: new Set(
          old.cards.flatMap((c) => {
            const ref = oldRefOf(c, side);
            return ref ? [ref] : [];
          }),
        ),
        parent: { cards: linkable, nameTags, prefixes, variationNamesFrom: namedBy(side) },
      });
      rows[side] = result.rows;
      collapsed[side] = result.collapsed;
    }
    if (collapsed.bsc + collapsed.sportlots > 0) {
      console.log(
        JSON.stringify({
          msg: "parallel_rows_collapsed",
          parallelId: args.parallelId,
          sourceKind,
          ...collapsed,
        }),
      );
    }

    const linkSide = (side: PlatformSide, source: readonly LinkableNbCard[]): SideLinkResult => {
      // Security 2 — the old cards' links, by key, break a tie.
      const earlierRefsByKey = new Map<string, Set<string>>();
      for (const [i, card] of old.cards.entries()) {
        const ref = oldRefOf(card, side);
        if (!ref) continue;
        const key = oldKeys[i];
        const refs = earlierRefsByKey.get(key);
        if (refs) refs.add(ref);
        else earlierRefsByKey.set(key, new Set([ref]));
      }
      return linkCardsToSide(source, rows[side], prefixes, {
        earlierRefsByKey,
        nameTags,
        variationNamesFrom: namedBy(side),
      });
    };
    const results: Partial<Record<PlatformSide, SideLinkResult>> = {};
    for (const side of toFetch) results[side] = linkSide(side, linkable);

    // NEO-1107 — the SOURCE's own list, read only when a row is left to
    // explain: what that marketplace calls and numbers each source card, and
    // which of its rows no source card holds (left out on the source).
    const asked = toFetch.filter((side) => {
      if (!plan.source.fetch[side]) return false;
      if (!insertCards.cards.some((c) => sourceRefOf(c, side))) return false;
      const outcomes = [...results[side]!.outcomes.values()];
      if (outcomes.some((o) => o.kind === "ambiguous")) return true;
      const byKey = new Set(
        outcomes.flatMap((o) => (o.kind === "linked" && o.via === "key" ? [o.card] : [])),
      );
      return rows[side].some((row) => !byKey.has(row));
    });
    const sourceLists = await Promise.all(
      asked.map((side) =>
        side === "bsc"
          ? fetchBscList(
              {
                filters: plan.source.bscFilters,
                sourceFacet: plan.source.bscSourceFacet,
              },
              "source",
            )
          : fetchSlList(plan.source.slIds.slice(0, MAX_SL_SETS_PER_BUILD), "source"),
      ),
    );
    const sourceBySide: Partial<Record<PlatformSide, LinkableNbCard[]>> = {};
    const sourceLeftOut: Partial<Record<PlatformSide, FetchedParallelCard[]>> = {};
    for (const [i, side] of asked.entries()) {
      const got = sourceLists[i];
      if (!got.ok) {
        return blocked(blockedSideFailed(side, got.failure.kind), { sidesFetched: answered });
      }
      const read = readParallelSourceList(
        got.cards,
        linkable.map((c, j) => {
          const ref = sourceRefOf(insertCards.cards[j], side);
          return ref ? { ...c, ref } : c;
        }),
        nameTags,
      );
      sourceBySide[side] = linkable.map((c) => {
        const listed = read.rowByCardId.get(c.id);
        return listed ? { ...c, asListed: listed } : c;
      });
      sourceLeftOut[side] = read.leftOut;
      results[side] = linkSide(side, sourceBySide[side]!);
    }

    // NEO-616 — where SportLots states no run for a card, the parallel's OWN
    // linked checklist rows may (a file such as a foil x colour layout prints
    // one per card); and a row whose number differs from its source card's
    // only in the prefix gives the copy that number (Jason, 2026-11-24).
    // NEO-1107 — the same rows also say which cards the parallel holds, so a
    // read that fails stops the build. A stored checklist too big to read
    // leaves everything as it would have been without one.
    let sectionRows: PublishedChecklistStoredRow[] = [];
    let checklistFacts = new Map<Id<"cardChecklist">, ChecklistRowFacts>();
    try {
      const stored = await ctx.runQuery(internal.publishedChecklists.rowsForLeaf, {
        selectorOptionId: args.parallelId,
      });
      if (stored.kind === "rows" && stored.rows.length > 0) {
        sectionRows = stored.rows;
        checklistFacts = checklistRowFactsForCards(
          insertCards.cards.map((c) => ({
            id: c._id,
            cardNumber: c.cardNumber,
            players: c.namesOnCard,
          })),
          stored.rows,
        );
      }
    } catch (err) {
      console.warn(
        JSON.stringify({
          msg: "parallel_checklist_runs_unread",
          parallelId: args.parallelId,
          error: err instanceof Error ? err.name : "unknown",
        }),
      );
      return blocked(BLOCKED_SECTION_UNREAD, { sidesFetched: answered });
    }

    const allRows = [...rows.bsc, ...rows.sportlots];
    const section = sectionRowsAsCards(sectionRows, variationNumbersOf([...linkable, ...allRows]));
    const sectionPairs = pairSectionWithSource(section, linkable, prefixes, nameTags);
    /** Fetched cards the section lists, and section rows a list carries. */
    // One side at a time: a card both sides list is one card, not two.
    const listedBySection = new Set(
      [rows.bsc, rows.sportlots].flatMap((side) => [
        ...claimedByAny(section, side, parallelPrefixes, nameTags),
      ]),
    );
    const sectionRowsOnAList = new Set(
      [rows.bsc, rows.sportlots].flatMap((side) => [
        ...claimedByAny(side, section, parallelPrefixes, nameTags),
      ]),
    );

    const linkedOn = (side: PlatformSide, cardId: string): FetchedRow | undefined => {
      const outcome = results[side]?.outcomes.get(cardId);
      return outcome?.kind === "linked" ? (outcome.card as FetchedRow) : undefined;
    };
    const linkedAnywhere = (cardId: string): boolean =>
      toFetch.some((side) => linkedOn(side, cardId) !== undefined);
    const linkableById = new Map(linkable.map((c) => [c.id, c]));

    type Copy = {
      sourceCardId: Id<"cardChecklist">;
      expect: { cardNumber: string; cardName: string; namesOnCard: string[] };
      key: string;
      bsc?: { ref: string; setId?: string };
      sportlots?: { ref: string; setId?: string };
      printRun?: number;
      /** NEO-714 — the copy's own print run that is not serial numbered. */
      unnumberedPrintRun?: number;
      /** NEO-1107 — a row of the parallel's own for this card is tagged numbered. */
      rowNumbered?: true;
      /** NEO-616 — the parallel's own number, when it differs from its source's. */
      cardNumber?: string;
      keepSku?: string;
      variationOfCardId?: Id<"cardChecklist">;
      sortOrder: number;
    };
    /**
     * One source card as the parallel's: its links, and its number and runs.
     * `sectionRow` is set for a card only the parallel's own section carries.
     */
    const copyOf = (
      card: (typeof insertCards.cards)[number],
      sectionRow?: SectionCard,
    ): Copy => {
      const bsc = linkedOn("bsc", card._id);
      const sl = linkedOn("sportlots", card._id);
      const facts = checklistFacts.get(card._id);
      // NEO-616 — a side that prints its own number for its own copy gives
      // it; else the parallel's own checklist row. Both sides: the number NB
      // prefers (letters, then digits, BSC first on a tie).
      const own = toFetch.flatMap((side) => {
        const number = results[side]?.ownNumbers.get(card._id);
        return number === undefined ? [] : [number];
      });
      const candidateNumber =
        own.length === 2
          ? preferCardNumber(own[0], own[1])
          : (own[0] ?? facts?.cardNumber);
      // Wrapper rule 7 (Jason, 2026-11-18): letters over digits. A side that
      // printed a bare "1" (SportLots strips prefixes) never replaces the
      // source's lettered "89B-1"; a lettered "T88-12" does replace a bare "12".
      // NEO-1109: equal but for capitals, the checklist row's spelling.
      const preferredNumber = inChecklistCapitals(
        candidateNumber !== undefined
          ? preferCardNumber(candidateNumber, card.cardNumber)
          : card.cardNumber,
        facts?.cardNumber ?? sectionPairs.rowBySourceId.get(card._id)?.cardNumber,
      );
      const ownNumber = preferredNumber !== card.cardNumber ? preferredNumber : undefined;
      // M3 — the print run is the PARALLEL's: SportLots', else BSC's, else its
      // own published-checklist row (NEO-616).
      const printRun = sl?.printRun ?? validPrintRun(bsc?.printRun) ?? facts?.printRun;
      // NEO-714 — BSC's, else SportLots', else the checklist row's.
      const unnumbered =
        bsc?.unnumberedPrintRun ?? sl?.unnumberedPrintRun ?? facts?.unnumberedPrintRun;
      const numbered = [bsc, sl, sectionRow].some((row) => hasAttribute(row?.attributes, "NUM"));
      return {
        sourceCardId: card._id,
        expect: {
          cardNumber: card.cardNumber,
          cardName: card.cardName,
          namesOnCard: card.namesOnCard,
        },
        key: cardKey(linkableById.get(card._id)!, nameTags),
        ...(bsc ? { bsc: { ref: bsc.ref, ...(bsc.setId ? { setId: bsc.setId } : {}) } } : {}),
        ...(sl ? { sportlots: { ref: sl.ref, ...(sl.setId ? { setId: sl.setId } : {}) } } : {}),
        ...(printRun !== undefined ? { printRun } : {}),
        ...(unnumbered !== undefined ? { unnumberedPrintRun: unnumbered } : {}),
        ...(numbered ? { rowNumbered: true as const } : {}),
        ...(ownNumber !== undefined ? { cardNumber: ownNumber } : {}),
        ...(card.variationOfCardId ? { variationOfCardId: card.variationOfCardId } : {}),
        sortOrder: card.sortOrder,
      };
    };
    /** What a page takes of a copy. */
    const copyArg = (c: Copy) => ({
      sourceCardId: c.sourceCardId,
      expect: c.expect,
      ...(c.bsc ? { bsc: c.bsc } : {}),
      ...(c.sportlots ? { sportlots: c.sportlots } : {}),
      ...(c.printRun !== undefined ? { printRun: c.printRun } : {}),
      ...(c.unnumberedPrintRun !== undefined
        ? { unnumberedPrintRun: c.unnumberedPrintRun }
        : {}),
      ...(c.rowNumbered ? { rowNumbered: true as const } : {}),
      ...(c.cardNumber !== undefined ? { cardNumber: c.cardNumber } : {}),
      ...(c.keepSku ? { keepSku: c.keepSku } : {}),
    });
    const copyFacts = (c: Copy): RebuildCopyFacts => ({
      card: linkableById.get(c.sourceCardId)!,
      cardNumber: c.cardNumber ?? c.expect.cardNumber,
      linked: { bsc: c.bsc !== undefined, sportlots: c.sportlots !== undefined },
    });

    // NEO-1107 — a source card on no marketplace list that the parallel's own
    // section lists is copied unlinked, unless a card born from a marketplace
    // row is that section row.
    const sectionCopies = (
      bornRows: readonly FetchedParallelCard[],
      here: {
        holds: (card: (typeof insertCards.cards)[number]) => boolean;
        rows: ReadonlySet<SectionCard>;
      },
    ): Map<Id<"cardChecklist">, SectionCard> => {
      // The born rows are what is left of the lists, so no name-only pair.
      const claimed = claimedByAny(bornRows, section, parallelPrefixes, nameTags, true);
      const out = new Map<Id<"cardChecklist">, SectionCard>();
      for (const card of insertCards.cards) {
        const row = sectionPairs.rowBySourceId.get(card._id);
        if (!row || claimed.has(row) || here.rows.has(row)) continue;
        if (linkedAnywhere(card._id) || here.holds(card)) continue;
        out.set(card._id, row);
      }
      return out;
    };
    // A section row no source card is paired with and no list carries is a
    // card of its own. One that several source cards tie on is too, unless an
    // unlinked copy is plausibly that card.
    const sectionOwnRows = (
      here: ReadonlySet<SectionCard>,
      cards: readonly RebuildCopyFacts[],
    ): SectionCard[] => {
      const free = (row: SectionCard) => !sectionRowsOnAList.has(row) && !here.has(row);
      const tied = withholdLeftoverSeenOnACopy(
        { bsc: sectionPairs.tied.filter(free), sportlots: [] },
        cards.map((c) => ({ ...c, linked: { bsc: false, sportlots: false } })),
        nameTags,
      ).kept.bsc as SectionCard[];
      return [...sectionPairs.unpaired.filter(free), ...tied].sort((a, b) => a.index - b.index);
    };
    /** `shaped` plus the cards built from `cards`, the section's own rows. */
    const withSectionCards = async (
      shaped: ReturnType<typeof shapeBornCards>,
      cards: readonly SectionCard[],
    ): Promise<ReturnType<typeof shapeBornCards>> => {
      if (cards.length === 0) return shaped;
      const texts = cards.flatMap((c) => sectionRows[c.index].teams);
      const resolveText = await resolveChecklistCommaTexts(ctx, args.parallelId, texts);
      const resolvePlace = await resolveChecklistPlaceTexts(ctx, args.parallelId, texts);
      const made = cards
        .map((c) => sectionDraft(sectionRows[c.index], c, resolveText, resolvePlace, adminId))
        .filter((d) => d.cardNumber.length <= MAX_CARD_NUMBER_LENGTH);
      const drafts = [...shaped.drafts, ...made];
      return {
        // `planned` and `drafts` line up by index (`bornParentsOf`).
        planned: [...shaped.planned, ...made.map((d) => ({ cardNumber: d.cardNumber }))],
        overlong: shaped.overlong,
        drafts,
        newBorn: variationsLast(drafts),
      };
    };
    /**
     * NEO-1107 — letters the born variations the parent set lacks
     * (`bornVariationNumbers`), in place: everything after reads the final
     * number. Any born card first takes its own checklist row's capitals.
     * A lettered card keeps what each source printed in
     * `sourceNumbers` and its letter in `letteredNumber`, which is what a later
     * run reads it by (`heldAsPrinted`).
     * Called once parents are resolved, which group on the source's.
     */
    const letterBornVariations = (
      drafts: readonly BornDraft[],
      taken: readonly string[],
      /** The cards born from marketplace rows, and the section rows of other cards. */
      market: ReturnType<typeof shapeBornCards>,
      otherRows: ReadonlySet<SectionCard | undefined>,
    ): void => {
      // A card's own checklist row does not take its letter from it.
      const ownRowNumbers = ownSectionNumbers(
        market.drafts,
        section.filter((row) => !otherRows.has(row)),
        parallelPrefixes,
        nameTags,
      );
      // NEO-1109: equal but for capitals, the checklist row's spelling.
      for (const [draft, number] of ownRowNumbers) {
        draft.cardNumber = inChecklistCapitals(draft.cardNumber, number);
      }
      const numbers = bornVariationNumbers(drafts, {
        parents: linkable,
        // A number a list or the section prints is spoken for even when its row
        // was not built (a tie, left out, withheld).
        taken: [...taken, ...[...allRows, ...section].map((row) => row.cardNumber)],
        ownRowNumbers,
        prefixes: { source: plan.sourcePrefix, parallel: plan.parallelPrefix },
        nameTags,
      });
      // `planned` and `drafts` line up by index.
      const rowsOfDraft = new Map(market.drafts.map((d, i) => [d, market.planned[i]]));
      const printed = (number: string) => clipSourceNumber(number.trim());
      for (const [draft, cardNumber] of numbers) {
        const born = rowsOfDraft.get(draft);
        // A draft of no marketplace row is its section row's own.
        const checklist = born ? ownRowNumbers.get(draft) : draft.cardNumber;
        draft.sourceNumbers = {
          ...(born?.bsc ? { bsc: printed(born.bsc.cardNumber) } : {}),
          ...(born?.sportlots ? { sportlots: printed(born.sportlots.cardNumber) } : {}),
          ...(checklist !== undefined ? { checklist: printed(checklist) } : {}),
        };
        draft.cardNumber = cardNumber;
        draft.letteredNumber = cardNumber;
      }
    };
    const rowsOfBorn = (born: readonly PlannedBorn[]): FetchedParallelCard[] =>
      born.flatMap((b) => [...(b.bsc ? [b.bsc] : []), ...(b.sportlots ? [b.sportlots] : [])]);
    const countLeftOut = (bySide: Record<PlatformSide, readonly FetchedParallelCard[]>) => {
      const cards = cardsAcrossSides(bySide, plan.parallelPrefix, nameTags);
      return {
        count: cards.length,
        cards: cards.slice(0, MAX_LISTED_CARDS).map((c) => safeMarketplaceText(cardLabel(c))),
      };
    };

    // NEO-616 — the parallel's own print run, from the cards it now holds.
    // The build is already done: a failure here is logged, never the build's.
    const refreshPrintRun = async (): Promise<void> => {
      try {
        await ctx.runMutation(internal.variantPrintRun.refreshVariantPrintRun, {
          selectorOptionId: args.parallelId,
        });
      } catch (err) {
        console.warn(
          JSON.stringify({
            msg: "parallel_print_run_refresh_failed",
            parallelId: args.parallelId,
            error: err instanceof Error ? err.name : "unknown",
          }),
        );
      }
    };

    // ── 4b. NEO-752: a collected parallel adds only its new cards ───────────
    // Jason, 2026-12-07: "If there are any listings associated with a card
    // then we should not do a full rebuild, rather we should query all
    // marketplaces and see if there are any additional new cards to add and
    // only add those." Every marketplace was asked above (a side that failed
    // already stopped the build, writing nothing). Nothing is deleted,
    // re-linked or renamed: a card the parallel has is left exactly as it is.
    if (addOnly) {
      // NEO-1107 — the section copies this run may make: never a card the
      // parallel already holds, nor one the plan copies from a list.
      const heldKeys = new Set(oldKeys);
      const rowsHere = claimedByCards(oldLinkable, section, parallelPrefixes, nameTags);
      const sectionCopiesHere = (
        bornRows: readonly FetchedParallelCard[],
        planning: ReadonlySet<string>,
      ) =>
        sectionCopies(bornRows, {
          holds: (card) =>
            planning.has(card._id) || heldKeys.has(cardKey(linkableById.get(card._id)!, nameTags)),
          rows: rowsHere,
        });
      const planned = planNewParallelCards({
        existing: oldLinkable,
        source: linkable,
        sourceBySide,
        sourceLeftOut,
        sourceRefs: { bsc: namedBy("bsc"), sportlots: namedBy("sportlots") },
        listedBySection,
        fetched: { bsc: rows.bsc, sportlots: rows.sportlots },
        prefixes: { source: plan.sourcePrefix, parallel: plan.parallelPrefix },
        nameTags,
        // As the first build: the section's copies are chosen provisionally, so
        // a contested row is not born beside one, and again after the plan.
        otherCopies: (candidates, copied) => {
          const provisional = sectionCopiesHere(candidates, copied);
          return insertCards.cards.flatMap((card) => {
            const row = provisional.get(card._id);
            return row ? [copyFacts(copyOf(card, row))] : [];
          });
        },
      });
      leftOutOnSource = countLeftOut(planned.leftOut);
      const sourceCardById = new Map(insertCards.cards.map((c) => [c._id as string, c]));
      const linkOf = linkOfFetched;

      // NEO-779 — link mode: the refs step 2 paired exactly once onto cards that
      // hold none on that side. Nothing else about those cards is written.
      if (linkMode && planned.attach.length > 0) {
        const byCard = new Map<
          string,
          { cardId: Id<"cardChecklist">; bsc?: { ref: string; setId?: string }; sportlots?: { ref: string; setId?: string } }
        >();
        for (const a of planned.attach) {
          const entry = byCard.get(a.cardId) ?? { cardId: a.cardId as Id<"cardChecklist"> };
          entry[a.side] = linkOf(a.card);
          byCard.set(a.cardId, entry);
        }
        const links = [...byCard.values()];
        for (let i = 0; i < links.length; i += ATTACH_REFS_PER_PAGE) {
          await ctx.runMutation(internal.parallelChecklistBuild.attachParallelCardRefs, {
            parallelId: args.parallelId,
            links: links.slice(i, i + ATTACH_REFS_PER_PAGE),
          });
        }
      }

      const newCopies: Copy[] = [];
      for (const pc of planned.copies) {
        const card = sourceCardById.get(pc.sourceCardId);
        if (!card) continue;
        const facts = checklistFacts.get(card._id);
        // The rebuild's own number rule (NEO-616), expression for expression:
        // the number a side prints for its own copy (the planner's, both sides
        // through `preferCardNumber`), else the parallel's own
        // published-checklist row; letters over digits against the source's.
        const candidateNumber = pc.prefixNumber ?? facts?.cardNumber;
        // NEO-1109: equal but for capitals, the checklist row's spelling.
        const preferredNumber = inChecklistCapitals(
          candidateNumber !== undefined
            ? preferCardNumber(candidateNumber, card.cardNumber)
            : card.cardNumber,
          facts?.cardNumber ?? sectionPairs.rowBySourceId.get(card._id)?.cardNumber,
        );
        const ownNumber = preferredNumber !== card.cardNumber ? preferredNumber : undefined;
        // M3 — the print run is the PARALLEL's: SportLots', else BSC's, else
        // its own published-checklist row (NEO-616). NEO-714 — the unnumbered run:
        // BSC's, else SportLots', else the checklist row's.
        const unnumbered =
          pc.bsc?.unnumberedPrintRun ??
          pc.sportlots?.unnumberedPrintRun ??
          facts?.unnumberedPrintRun;
        const printRun =
          pc.sportlots?.printRun ?? validPrintRun(pc.bsc?.printRun) ?? facts?.printRun;
        const numbered = [pc.bsc, pc.sportlots].some((row) =>
          hasAttribute(row?.attributes, "NUM"),
        );
        newCopies.push({
          sourceCardId: card._id,
          expect: {
            cardNumber: card.cardNumber,
            cardName: card.cardName,
            namesOnCard: card.namesOnCard,
          },
          key: cardKey(linkableById.get(card._id)!, nameTags),
          ...(pc.bsc ? { bsc: linkOf(pc.bsc) } : {}),
          ...(pc.sportlots ? { sportlots: linkOf(pc.sportlots) } : {}),
          ...(printRun !== undefined ? { printRun } : {}),
          ...(unnumbered !== undefined ? { unnumberedPrintRun: unnumbered } : {}),
          ...(numbered ? { rowNumbered: true as const } : {}),
          ...(ownNumber !== undefined ? { cardNumber: ownNumber } : {}),
          ...(card.variationOfCardId ? { variationOfCardId: card.variationOfCardId } : {}),
          sortOrder: card.sortOrder,
        });
      }

      // NEO-1107 — the section's own cards the parallel does not hold yet.
      const fromSection = sectionCopiesHere(
        rowsOfBorn(planned.born),
        new Set<string>(newCopies.map((c) => c.sourceCardId)),
      );
      for (const card of insertCards.cards) {
        const row = fromSection.get(card._id);
        if (row) newCopies.push(copyOf(card, row));
      }
      const ownRows = sectionOwnRows(rowsHere, [
        ...newCopies.map(copyFacts),
        ...oldLinkable.map((card) => ({
          card,
          cardNumber: card.cardNumber,
          linked: { bsc: false, sportlots: false },
        })),
      ]);

      // Parents before their variations, as the rebuild inserts them.
      newCopies.sort((a, b) => {
        const va = a.variationOfCardId ? 1 : 0;
        const vb = b.variationOfCardId ? 1 : 0;
        return va - vb || a.sortOrder - b.sortOrder;
      });
      // A variation copy whose parent is already on the parallel (not copied
      // this run) takes that card as its parent, when exactly one card there
      // has the source parent's key; otherwise it is left without one.
      const parallelIdByKey = new Map<string, Id<"cardChecklist">[]>();
      old.cards.forEach((c, i) => {
        const bucket = parallelIdByKey.get(oldKeys[i]);
        if (bucket) bucket.push(c._id);
        else parallelIdByKey.set(oldKeys[i], [c._id]);
      });
      const parentOnParallel = (
        sourceParentId: Id<"cardChecklist">,
      ): Id<"cardChecklist"> | undefined => {
        const parent = sourceCardById.get(sourceParentId);
        const hits = parent
          ? (parallelIdByKey.get(cardKey(linkableById.get(parent._id)!, nameTags)) ?? [])
          : [];
        return hits.length === 1 ? hits[0] : undefined;
      };

      // A number past `MAX_CARD_NUMBER_LENGTH` is the one value a born row has
      // no bound on (the commit refuses it at its boundary): such a card is not
      // inserted, and the side(s) that printed it are left for the operator as
      // ties, as for any card this build cannot place.
      const marketShaped = shapeBornCards(planned.born);
      const shaped = await withSectionCards(marketShaped, ownRows);
      const tieSides: Record<PlatformSide, FetchedParallelCard[]> = {
        bsc: [...planned.ties.bsc],
        sportlots: [...planned.ties.sportlots],
      };
      for (const b of shaped.overlong) {
        if (b.bsc) tieSides.bsc.push(b.bsc);
        if (b.sportlots) tieSides.sportlots.push(b.sportlots);
      }
      const bornParent = bornParentsOf(
        shaped,
        old.cards.map((c) => ({
          cardNumber: c.cardNumber,
          cardName: c.cardName,
          players: c.namesOnCard,
          isVariation: !!c.isVariation,
          variationLabel: c.cardVariation,
          setKey: c.setId ?? "unattributed",
        })),
        newCopies.map((c) => ({
          cardNumber: c.cardNumber ?? c.expect.cardNumber,
          cardName: linkableById.get(c.sourceCardId)?.cardName ?? "",
          players: linkableById.get(c.sourceCardId)?.namesOnCard ?? [],
          isVariation: !!sourceCardById.get(c.sourceCardId)?.isVariation,
          variationLabel: sourceCardById.get(c.sourceCardId)?.cardVariation,
          setKey: bornSetKeyOf(c.bsc, c.sportlots),
        })),
        nameTags,
      );
      const parentOfBorn = new Map<string, BornParentId>();
      for (const [key, parent] of bornParent) {
        parentOfBorn.set(key, {
          ...(parent.held !== undefined ? { cardId: old.cards[parent.held]._id } : {}),
          ...(parent.copy !== undefined
            ? { copiedFrom: newCopies[parent.copy].sourceCardId }
            : {}),
          ...(parent.bornKey !== undefined ? { bornKey: parent.bornKey } : {}),
        });
      }
      letterBornVariations(
        shaped.drafts,
        [
          ...old.cards.map((c) => c.cardNumber),
          ...newCopies.map((c) => c.cardNumber ?? c.expect.cardNumber),
        ],
        marketShaped,
        new Set([
          ...rowsHere,
          ...ownRows,
          ...newCopies.map((c) => sectionPairs.rowBySourceId.get(c.sourceCardId)),
        ]),
      );

      const addedCards: string[] = [];
      const listPushAdd = (list: string[], label: string) => {
        if (list.length < MAX_LISTED_CARDS) list.push(label);
      };
      let addedCount = 0;
      let missingAdd = 0;
      let changedAdd = 0;
      let titlesToFixAdd = 0;
      const newIdOf = new Map<string, Id<"cardChecklist">>();
      // NEO-321 (audit N1) — a page may stop early on its budget; the next one
      // starts where it stopped (`processed`).
      for (let i = 0; i < newCopies.length; ) {
        const pageCopies = newCopies.slice(i, i + INSERT_COPIES_PER_PAGE);
        const remap: Array<{ from: Id<"cardChecklist">; to: Id<"cardChecklist"> }> = [];
        for (const copy of pageCopies) {
          const parent = copy.variationOfCardId;
          if (!parent) continue;
          const to = newIdOf.get(parent) ?? parentOnParallel(parent);
          if (to) remap.push({ from: parent, to });
        }
        const page = await ctx.runMutation(
          internal.parallelChecklistBuild.insertNewParallelCardsPage,
          {
            parallelId: args.parallelId,
            sourceId: plan.sourceId,
            copies: pageCopies.map(copyArg),
            born: [],
            remap,
            ...queuedByField(adminId),
          },
        );
        if (page.changed) {
          return blocked(blockedChangedMidBuild(0), { sidesFetched: answered });
        }
        for (const { from, to } of page.created) {
          newIdOf.set(from, to);
          addedCount++;
          const card = sourceCardById.get(from);
          if (card) listPushAdd(addedCards, cardLabel(card));
        }
        missingAdd += page.missing;
        changedAdd += page.skippedChangedSource;
        titlesToFixAdd += page.titlesToFix;
        i += Math.max(1, page.processed);
      }
      const bornInserted = await insertBornCards(ctx, {
        parallelId: args.parallelId,
        sourceId: plan.sourceId,
        newBorn: shaped.newBorn,
        parentOfBorn,
        newIdOf,
        queuedBy: queuedByField(adminId),
      });
      if (bornInserted.changed) {
        return blocked(blockedChangedMidBuild(0), { sidesFetched: answered });
      }
      for (const label of bornInserted.labels) {
        addedCount++;
        listPushAdd(addedCards, label);
      }
      titlesToFixAdd += bornInserted.titlesToFix;
      await refreshPrintRun();

      const tieCards = (side: PlatformSide) => ({
        count: tieSides[side].length,
        cards: tieSides[side]
          .slice(0, MAX_LISTED_CARDS)
          .map((c) => safeMarketplaceText(cardLabel(c))),
      });
      const result: BuildParallelResult = {
        status: "built",
        copied: addedCount,
        notCopied: 0,
        unlinked: zero(),
        ambiguous: zero(),
        sidesFetched: answered,
        sidesSkipped: skipped,
        earlierLinksMissing: zero(),
        stillListedNotRelinked: zero(),
        legacyLinksRemoved: zero(),
        skippedChangedSource: missingAdd + changedAdd,
        titlesToFix: titlesToFixAdd,
        extraOnMarketplace: {
          bsc: { count: 0, cards: [] },
          sportlots: { count: 0, cards: [] },
        },
        leftOutOnSource,
        cards: { leftOff: [], unlinked: emptyLists(), ambiguous: emptyLists() },
        rebuilt: false,
        mode: "addNew",
        added: { count: addedCount, cards: addedCards },
        ties: { bsc: tieCards("bsc"), sportlots: tieCards("sportlots") },
        alreadyHere: {
          bsc: planned.alreadyHere.bsc.length,
          sportlots: planned.alreadyHere.sportlots.length,
        },
      };
      logBuild(args.parallelId, sourceKind, result, startedAt);
      return result;
    }

    // NEO-1107 — which cards this parallel gets. With no card to read from any
    // marketplace and no section of its own, it is the whole source, unlinked.
    const allRowsEmpty = toFetch.length > 0 && allRows.length === 0;
    const copyWholeSource =
      section.length === 0 &&
      (toFetch.length === 0 || (allRowsEmpty && old.cards.length === 0));
    const nothingHere = { holds: () => false, rows: new Set<SectionCard>() };

    // NEO-917 (Jason, 2026-12-19: "Keep the parallel's unmatched cards: add
    // them as their own cards. 'Check for new cards' already does this."): the
    // marketplace cards no insert card claimed become cards of the parallel,
    // paired across sides and shaped by the add-new build's own code
    // (`pairLeftoverAcrossSides`, `shapeBornCards`). A parent card found on no
    // marketplace is still left off (J2). A rival, an over-long number and a
    // card a number ending could not settle stay with the operator and are
    // counted in `extraOnMarketplace`.
    // NEO-1107 — so are the cards source cards claim and none is paired with.
    // A leftover a copy lacking its side is plausibly the same card as (the same
    // player(s), or the same number and variation flag) is not born beside that
    // copy: it stays counted in `extraOnMarketplace`, as on main.
    const candidates: Record<PlatformSide, FetchedParallelCard[]> = { bsc: [], sportlots: [] };
    for (const side of toFetch) {
      const unheld = new Set([...results[side]!.unclaimed, ...results[side]!.contested]);
      candidates[side] = rows[side].filter((row) => unheld.has(row));
    }
    const provisional = sectionCopies([...candidates.bsc, ...candidates.sportlots], nothingHere);
    const seenOnCopy = withholdLeftoverSeenOnACopy(
      candidates,
      insertCards.cards.flatMap((card) => {
        const row = provisional.get(card._id);
        if (row) return [copyFacts(copyOf(card, row))];
        return copyWholeSource || linkedAnywhere(card._id) ? [copyFacts(copyOf(card))] : [];
      }),
      nameTags,
    );
    // NEO-1107 — a card the source left out is left out here too, unless the
    // parallel's own section lists it.
    const omitted: Record<PlatformSide, FetchedParallelCard[]> = { bsc: [], sportlots: [] };
    const toPair: Record<PlatformSide, FetchedParallelCard[]> = { bsc: [], sportlots: [] };
    for (const side of toFetch) {
      const kept = seenOnCopy.kept[side];
      const leftOut = sourceLeftOut[side]
        ? leftoversLeftOutOnSource(kept, sourceLeftOut[side]!, { nameTags, prefixes })
        : new Set<FetchedParallelCard>();
      for (const row of kept) {
        (leftOut.has(row) && !listedBySection.has(row) ? omitted : toPair)[side].push(row);
      }
    }
    leftOutOnSource = countLeftOut(omitted);
    const bornPlan = pairLeftoverAcrossSides(toPair, plan.parallelPrefix, nameTags);
    const marketBorn = shapeBornCards(bornPlan.born);

    const fromSection = sectionCopies(rowsOfBorn(marketBorn.planned), nothingHere);
    const copies: Copy[] = [];
    const unlinked = zero();
    const ambiguous = zero();
    for (const side of toFetch) ambiguous[side] = results[side]!.ambiguous;
    const lists = {
      leftOff: [] as string[],
      unlinked: emptyLists(),
      ambiguous: emptyLists(),
    };
    const listPush = (list: string[], label: string) => {
      if (list.length < MAX_LISTED_CARDS) list.push(label);
    };
    for (const card of insertCards.cards) {
      const label = cardLabel(card);
      const outcomeOn = (side: PlatformSide) => results[side]?.outcomes.get(card._id);
      for (const side of toFetch) {
        if (outcomeOn(side)?.kind === "ambiguous") {
          listPush(lists.ambiguous[side], label);
        }
      }
      const sectionRow = fromSection.get(card._id);
      // J2 — a card on none of this parallel's lists is not one of its cards.
      if (!copyWholeSource && !linkedAnywhere(card._id) && !sectionRow) {
        listPush(lists.leftOff, label);
        continue;
      }
      for (const side of toFetch) {
        if (outcomeOn(side)?.kind === "none") {
          unlinked[side]++;
          listPush(lists.unlinked[side], label);
        }
      }
      copies.push(copyOf(card, sectionRow));
    }
    const ownRows = sectionOwnRows(nothingHere.rows, copies.map(copyFacts));
    const bornShaped = await withSectionCards(marketBorn, ownRows);
    const sectionBornCount = bornShaped.drafts.length - marketBorn.drafts.length;

    const sourceCardById = new Map(insertCards.cards.map((c) => [c._id as string, c]));
    const unplaced: Record<PlatformSide, Set<FetchedParallelCard>> = {
      bsc: new Set([
        ...bornPlan.ties.bsc,
        ...(results.bsc?.tied ?? []),
        ...seenOnCopy.withheld.bsc,
      ]),
      sportlots: new Set([
        ...bornPlan.ties.sportlots,
        ...(results.sportlots?.tied ?? []),
        ...seenOnCopy.withheld.sportlots,
      ]),
    };
    for (const b of bornShaped.overlong) {
      if (b.bsc) unplaced.bsc.add(b.bsc);
      if (b.sportlots) unplaced.sportlots.add(b.sportlots);
    }
    const extraOnMarketplace = {
      bsc: { count: 0, cards: [] as string[] },
      sportlots: { count: 0, cards: [] as string[] },
    };
    for (const side of toFetch) {
      const left = rows[side].filter((f) => unplaced[side].has(f));
      extraOnMarketplace[side] = {
        count: left.length,
        cards: left.slice(0, MAX_LISTED_CARDS).map((c) => safeMarketplaceText(cardLabel(c))),
      };
    }
    // Nothing copied over cards the parallel already holds: refused, as on main,
    // and nothing is deleted. A first build (no old cards) with nothing copied
    // still births the marketplace's own cards. NEO-1107 — a parallel's own
    // section supplies its cards, so it is not this case, unless the old cards
    // are linked on a side asked here and no new card would hold any link.
    const dropsEveryLink =
      old.cards.some((c) => toFetch.some((side) => oldRefOf(c, side))) &&
      ![...copies, ...bornShaped.drafts].some((c) => c.bsc || c.sportlots);
    if ((copies.length === 0 && sectionBornCount === 0 && old.cards.length > 0) || dropsEveryLink) {
      return blocked(BLOCKED_NOTHING_MATCHED, { sidesFetched: answered });
    }
    // NEO-1107 — a first build with no card to write is said, so it can be run
    // again, rather than reported as built and empty.
    if (old.cards.length === 0 && copies.length + bornShaped.drafts.length === 0) {
      // The marketplace cards it couldn't place are still said, or nobody
      // would learn which they are.
      return blocked(BLOCKED_NOTHING_BUILT, {
        sidesFetched: answered,
        notCopied: insertCards.cards.length,
        leftOff: lists.leftOff,
        extraOnMarketplace,
      });
    }
    // Before anything is deleted: a build never makes a parallel the next
    // rebuild would refuse for size.
    if (copies.length + bornShaped.planned.length > MAX_INSERT_CARDS_FOR_BUILD) {
      return blocked(BLOCKED_TOO_MANY_CARDS, { sidesFetched: answered });
    }
    // The old cards are deleted before anything is inserted, so a born
    // variation's parent is a copy of this run or another born card.
    const bornParent = bornParentsOf(
      bornShaped,
      [],
      copies.map((c) => ({
        cardNumber: c.cardNumber ?? c.expect.cardNumber,
        cardName: linkableById.get(c.sourceCardId)?.cardName ?? "",
        players: linkableById.get(c.sourceCardId)?.namesOnCard ?? [],
        isVariation: !!sourceCardById.get(c.sourceCardId)?.isVariation,
        variationLabel: sourceCardById.get(c.sourceCardId)?.cardVariation,
        setKey: bornSetKeyOf(c.bsc, c.sportlots),
      })),
      nameTags,
    );
    const parentOfBorn = new Map<string, BornParentId>();
    for (const [key, parent] of bornParent) {
      parentOfBorn.set(key, {
        ...(parent.copy !== undefined ? { copiedFrom: copies[parent.copy].sourceCardId } : {}),
        ...(parent.bornKey !== undefined ? { bornKey: parent.bornKey } : {}),
      });
    }
    // The old cards are replaced, so their numbers are not taken.
    letterBornVariations(
      bornShaped.drafts,
      copies.map((c) => c.cardNumber ?? c.expect.cardNumber),
      marketBorn,
      new Set([
        ...ownRows,
        ...copies.map((c) => sectionPairs.rowBySourceId.get(c.sourceCardId)),
      ]),
    );

    // R2 — a copy keeps the SKU of the old card it clearly replaces: same key
    // (so the same insert card) AND the same marketplace ref on a side.
    // Exactly one old card for the copy, and that old card claimed by exactly
    // one copy; anything else gets a fresh SKU.
    const oldByKey = new Map<string, number[]>();
    oldKeys.forEach((key, i) => {
      const bucket = oldByKey.get(key);
      if (bucket) bucket.push(i);
      else oldByKey.set(key, [i]);
    });
    const oldForCopy = new Map<Copy, number>();
    const copiesPerOld = new Map<number, number>();
    for (const copy of copies) {
      // NEO-496 (NQ2) — with no side asked there is no ref to compare (and
      // no old card holds one): the key alone, exactly one each way.
      const hits = (oldByKey.get(copy.key) ?? []).filter((i) => {
        if (toFetch.length === 0) return true;
        const card = old.cards[i];
        return (
          (copy.bsc !== undefined && card.bscRef === copy.bsc.ref) ||
          (copy.sportlots !== undefined && card.slRef === copy.sportlots.ref)
        );
      });
      if (hits.length === 1) {
        oldForCopy.set(copy, hits[0]);
        copiesPerOld.set(hits[0], (copiesPerOld.get(hits[0]) ?? 0) + 1);
      }
    }
    // NEO-917 — a born card keeps the SKU of the old card it clearly replaces
    // by the same rule: the same key (number, who, variation) AND the same
    // marketplace ref on a side, exactly one old card each way.
    const oldForBorn = new Map<BornDraft, number>();
    for (const draft of bornShaped.drafts) {
      const hits = (
        oldByKey.get(
          cardKey({
            cardNumber: draft.cardNumber,
            cardName: draft.cardName,
            namesOnCard: bornPrintedNames(draft.players),
            isTeamCard: draft.players.length === 0 && (draft.teams?.length ?? 0) > 0,
            isVariation: draft.isVariation === true,
            ...(draft.cardVariation ? { cardVariation: draft.cardVariation } : {}),
          }, nameTags),
        ) ?? []
      ).filter((i) => {
        // With no side asked there is no ref to compare: the key alone.
        if (toFetch.length === 0) return true;
        const card = old.cards[i];
        return (
          (draft.bsc !== undefined && card.bscRef === draft.bsc.ref) ||
          (draft.sportlots !== undefined && card.slRef === draft.sportlots.ref)
        );
      });
      if (hits.length === 1) {
        oldForBorn.set(draft, hits[0]);
        copiesPerOld.set(hits[0], (copiesPerOld.get(hits[0]) ?? 0) + 1);
      }
    }
    for (const [copy, i] of oldForCopy) {
      const sku = old.cards[i].sku;
      if (sku && copiesPerOld.get(i) === 1) copy.keepSku = sku;
    }
    for (const [draft, i] of oldForBorn) {
      const sku = old.cards[i].sku;
      if (sku && copiesPerOld.get(i) === 1) draft.keepSku = sku;
    }

    // Classify every old link BEFORE anything is deleted.
    const newRefs = { bsc: new Set<string>(), sportlots: new Set<string>() };
    for (const copy of copies) {
      if (copy.bsc) newRefs.bsc.add(copy.bsc.ref);
      if (copy.sportlots) newRefs.sportlots.add(copy.sportlots.ref);
    }
    // A born card that carries a ref an old card held is a link kept, not dropped.
    for (const draft of bornShaped.drafts) {
      if (draft.bsc) newRefs.bsc.add(draft.bsc.ref);
      if (draft.sportlots) newRefs.sportlots.add(draft.sportlots.ref);
    }
    const listedRefs = {
      // The lists as fetched: a ref whose identical twin was collapsed away
      // is still listed.
      bsc: new Set(rawCards("bsc").map((c) => c.ref)),
      sportlots: new Set(rawCards("sportlots").map((c) => c.ref)),
    };
    const classify = (refsBySide: Record<PlatformSide, Iterable<string>>, relinked: typeof newRefs) => {
      const gone = zero();
      const listed = zero();
      const legacy = zero();
      for (const side of SIDES) {
        for (const ref of new Set(refsBySide[side])) {
          if (!plan.owned[side]) legacy[side]++;
          else if (!listedRefs[side].has(ref)) gone[side]++;
          else if (!relinked[side].has(ref)) listed[side]++;
        }
      }
      return { gone, listed, legacy };
    };
    const oldRefsBySide = {
      bsc: old.cards.flatMap((c) => (c.bscRef ? [c.bscRef] : [])),
      sportlots: old.cards.flatMap((c) => (c.slRef ? [c.slRef] : [])),
    };
    const classified = classify(oldRefsBySide, newRefs);

    // ── 5. blocks again, then delete, then insert ───────────────────────────
    const recheck = await checkBlocks(ctx, args.parallelId);
    if (recheck.blockedReason) {
      return blocked(recheck.blockedReason, { sidesFetched: answered });
    }
    // NEO-752 — a collector who arrived since the first check: this build was
    // planned as a replacement, and a collected card is never deleted. Stopped
    // before the first page is removed; the next build adds new cards only.
    if (recheck.collected) {
      return blocked(BLOCKED_CHANGED_NOTHING_CLEARED, { sidesFetched: answered });
    }

    const dropped = { bsc: [] as string[], sportlots: [] as string[] };
    let deletedTotal = 0;
    for (;;) {
      const page = await ctx.runMutation(
        internal.parallelChecklistBuild.deleteParallelCardsPage,
        { parallelId: args.parallelId, sourceId: plan.sourceId },
      );
      if (page.blockedReason) {
        // Security 3 — a block after the first page is a PARTIAL WIPE, and is
        // said out loud: the sentence, the count removed and the links that
        // went with them. Before the first page nothing was touched.
        const lost = classify(dropped, { bsc: new Set(), sportlots: new Set() });
        return blocked(
          deletedTotal > 0 ? BLOCKED_CHANGED_MID_BUILD : page.blockedReason,
          {
            sidesFetched: answered,
            ...(deletedTotal > 0
              ? {
                  deletedCount: deletedTotal,
                  earlierLinksMissing: lost.gone,
                  stillListedNotRelinked: lost.listed,
                  legacyLinksRemoved: lost.legacy,
                }
              : {}),
          },
        );
      }
      deletedTotal += page.deleted;
      dropped.bsc.push(...page.refs.bsc);
      dropped.sportlots.push(...page.refs.sportlots);
      if (page.done) break;
    }

    // Parents before their variations, so a variation's parent copy exists
    // by the time it is inserted; ties keep the checklist's own order.
    copies.sort((a, b) => {
      const va = a.variationOfCardId ? 1 : 0;
      const vb = b.variationOfCardId ? 1 : 0;
      return va - vb || a.sortOrder - b.sortOrder;
    });
    const newIdOf = new Map<string, Id<"cardChecklist">>();
    let firstCreatedId: Id<"cardChecklist"> | undefined;
    let missing = 0;
    let changedSources = 0;
    // NEO-535 — summed across pages: the build is paged, never one call.
    let titlesToFix = 0;
    // NEO-321 (audit N1) — a page may stop early on its read budget; the
    // next page starts where it stopped (`processed`), never skipping a copy.
    for (let i = 0; i < copies.length; ) {
      const pageCopies = copies.slice(i, i + INSERT_COPIES_PER_PAGE);
      const remap: Array<{ from: Id<"cardChecklist">; to: Id<"cardChecklist"> }> = [];
      for (const copy of pageCopies) {
        const parent = copy.variationOfCardId;
        const to = parent ? newIdOf.get(parent) : undefined;
        if (parent && to) remap.push({ from: parent, to });
      }
      const page = await ctx.runMutation(
        internal.parallelChecklistBuild.insertParallelCardsPage,
        {
          parallelId: args.parallelId,
          sourceId: plan.sourceId,
          ...(firstCreatedId ? { firstCreatedId } : {}),
          copies: pageCopies.map(copyArg),
          remap,
          ...queuedByField(adminId),
        },
      );
      if (page.changed) {
        // Security 4 — another build got here first.
        const lost = classify(dropped, { bsc: new Set(), sportlots: new Set() });
        return blocked(blockedChangedMidBuild(deletedTotal), {
          sidesFetched: answered,
          deletedCount: deletedTotal,
          earlierLinksMissing: lost.gone,
          stillListedNotRelinked: lost.listed,
          legacyLinksRemoved: lost.legacy,
        });
      }
      for (const { from, to } of page.created) {
        newIdOf.set(from, to);
        firstCreatedId ??= to;
      }
      missing += page.missing;
      changedSources += page.skippedChangedSource;
      // A refused page (`changed`) carries no count; this one was not refused.
      titlesToFix += "titlesToFix" in page ? (page.titlesToFix ?? 0) : 0;
      // Every page that was not `changed` consumes at least its first copy;
      // the floor keeps a misbehaving page from spinning this loop.
      i += Math.max(1, page.processed);
    }

    // NEO-917 — the cards born from the marketplace's own rows, after the
    // copies, guarded as the copies are (the run's first created card, or an
    // empty parallel while it has made none).
    const bornInserted = await insertBornCards(ctx, {
      parallelId: args.parallelId,
      sourceId: plan.sourceId,
      newBorn: bornShaped.newBorn,
      parentOfBorn,
      newIdOf,
      queuedBy: queuedByField(adminId),
      guard: { firstCreatedId },
    });
    if (bornInserted.changed) {
      // Security 4 — another build got here first.
      const lost = classify(dropped, { bsc: new Set(), sportlots: new Set() });
      return blocked(blockedChangedMidBuild(deletedTotal), {
        sidesFetched: answered,
        deletedCount: deletedTotal,
        earlierLinksMissing: lost.gone,
        stillListedNotRelinked: lost.listed,
        legacyLinksRemoved: lost.legacy,
      });
    }
    titlesToFix += bornInserted.titlesToFix;
    const bornAdded = bornShaped.drafts.filter((d) => bornInserted.createdKeys.has(d.key));
    const addedCards: string[] = [];
    for (const label of bornInserted.labels) listPush(addedCards, label);

    // A copy skipped for a changed source (or a born card a page did not make)
    // re-links nothing: re-classify with the refs that actually landed.
    const landedRefs = { bsc: new Set<string>(), sportlots: new Set<string>() };
    for (const copy of copies) {
      if (!newIdOf.has(copy.sourceCardId)) continue;
      if (copy.bsc) landedRefs.bsc.add(copy.bsc.ref);
      if (copy.sportlots) landedRefs.sportlots.add(copy.sportlots.ref);
    }
    for (const draft of bornAdded) {
      if (draft.bsc) landedRefs.bsc.add(draft.bsc.ref);
      if (draft.sportlots) landedRefs.sportlots.add(draft.sportlots.ref);
    }
    const final =
      missing + changedSources > 0 || bornAdded.length < bornShaped.drafts.length
        ? classify(oldRefsBySide, landedRefs)
        : classified;

    await refreshPrintRun();

    const copied = newIdOf.size;
    // A side the parallel holds ids on that is paused was never read.
    const pausedOwned = SIDES.filter((side) => plan.owned[side] && plan.paused[side]);
    const result: BuildParallelResult = {
      status: "built",
      copied,
      notCopied: insertCards.cards.length - copied,
      unlinked,
      ambiguous,
      sidesFetched: answered,
      sidesSkipped: skipped,
      earlierLinksMissing: final.gone,
      stillListedNotRelinked: final.listed,
      legacyLinksRemoved: final.legacy,
      skippedChangedSource: missing + changedSources,
      titlesToFix,
      extraOnMarketplace,
      leftOutOnSource,
      // NEO-1107 — no marketplace listed a card: the source was copied whole.
      ...(copyWholeSource && allRowsEmpty && copied > 0
        ? {
            copiedUnlisted: true as const,
            ...(pausedOwned.length > 0 ? { sidesPaused: pausedOwned } : {}),
          }
        : {}),
      cards: lists,
      rebuilt: deletedTotal > 0,
      mode: "rebuild",
      // NEO-917 — the marketplace's own cards kept as the parallel's.
      ...(bornAdded.length > 0
        ? { added: { count: bornAdded.length, cards: addedCards } }
        : {}),
    };
    logBuild(args.parallelId, sourceKind, result, startedAt);
    return result;
  },
});

/**
 * Clear the parallel's stale review state in bounded pages, after judging
 * EVERY staged row: if any shows life within `REVIEW_ACTIVE_WINDOW_MS`,
 * nothing is deleted and the answer is `live`. Logs the counts cleared.
 */
async function clearStaleReviewState(
  ctx: Pick<ActionCtx, "runQuery" | "runMutation">,
  parallelId: Id<"selectorOptions">,
): Promise<{ live: boolean; candidates: number }> {
  const cutoff = Date.now() - REVIEW_ACTIVE_WINDOW_MS;
  let staged = 0;
  let cursor: string | null = null;
  for (;;) {
    const page: {
      rows: number;
      lastActiveAt: number;
      isDone: boolean;
      continueCursor: string;
    } = await ctx.runQuery(
      internal.parallelChecklistBuild.scanParallelReviewPage,
      { parallelId, cursor },
    );
    if (page.lastActiveAt >= cutoff) {
      return { live: true, candidates: 0 };
    }
    staged += page.rows;
    if (page.isDone) break;
    cursor = page.continueCursor;
  }
  if (staged === 0) return { live: false, candidates: 0 };

  let candidates = 0;
  for (;;) {
    const page = await ctx.runMutation(
      internal.parallelChecklistBuild.clearParallelReviewPage,
      { parallelId, cutoff },
    );
    candidates += page.candidates;
    if (page.live || page.done) {
      // Ids and counts only.
      console.log(
        JSON.stringify({
          msg: "parallel_review_state_cleared",
          parallelId,
          candidates,
          stoppedOnLiveSession: page.live,
        }),
      );
      return { live: page.live, candidates };
    }
  }
}

/**
 * NEO-321 (audit N1) — read every page of a card loader, summing documents
 * and bytes. Past `MAX_INSERT_CARDS_FOR_BUILD` cards or
 * `MAX_CARD_BYTES_FOR_BUILD` bytes the answer is `overLimit` and no cards, so
 * the caller refuses with its too-many-cards sentence instead of a raw read
 * error. Every page makes progress (a byte-split page still returns the row
 * that crossed the bound); the page count is bounded besides.
 */
async function loadCardsPaged<C>(
  readPage: (cursor: string | null) => Promise<{
    cards: C[];
    isDone: boolean;
    continueCursor: string;
    bytesRead: number;
  }>,
): Promise<{ cards: C[]; overLimit: boolean }> {
  const cards: C[] = [];
  let bytes = 0;
  let cursor: string | null = null;
  for (let pages = 1; ; pages++) {
    const page = await readPage(cursor);
    cards.push(...page.cards);
    bytes += page.bytesRead;
    if (
      cards.length > MAX_INSERT_CARDS_FOR_BUILD ||
      bytes > MAX_CARD_BYTES_FOR_BUILD ||
      (!page.isDone && pages > MAX_INSERT_CARDS_FOR_BUILD)
    ) {
      return { cards: [], overLimit: true };
    }
    if (page.isDone) return { cards, overLimit: false };
    cursor = page.continueCursor;
  }
}

/**
 * Walk every page of the block check; the first block found wins.
 *
 * NEO-752 — except that a collected card (`collected`) makes the build add new
 * cards only, so a scan or a cross-listing found before it is not a block:
 * the walk goes on until a collected card is found or the cards run out, and
 * answers `collected` with no `blockedReason`. A live review still stops it
 * at once.
 */
async function checkBlocks(
  ctx: Pick<ActionCtx, "runQuery">,
  parallelId: Id<"selectorOptions">,
): Promise<{
  blockedReason?: string;
  collected: boolean;
  cards: number;
  linked: SideCounts;
}> {
  let cursor: string | null = null;
  let cards = 0;
  let firstBlock: string | undefined;
  const linked: SideCounts = { bsc: 0, sportlots: 0 };
  for (;;) {
    const page: {
      blockedReason?: string;
      collected: boolean;
      cards: number;
      linked: SideCounts;
      isDone: boolean;
      continueCursor: string;
    } = await ctx.runQuery(
      internal.parallelChecklistBuild.checkParallelBuildBlocksPage,
      { parallelId, cursor },
    );
    if (page.blockedReason === BLOCKED_REVIEW_OPEN) {
      return { blockedReason: page.blockedReason, collected: false, cards, linked };
    }
    firstBlock ??= page.blockedReason;
    cards += page.cards;
    linked.bsc += page.linked.bsc;
    linked.sportlots += page.linked.sportlots;
    if (page.collected) return { collected: true, cards, linked };
    if (page.isDone) {
      return { ...(firstBlock ? { blockedReason: firstBlock } : {}), collected: false, cards, linked };
    }
    cursor = page.continueCursor;
  }
}

/**
 * NEO-321 follow-up — one line per side that answered: how long it took, how
 * many pages and cards. A re-run reads these to see whether fetches were
 * slowing down before they failed. No names, no refs, no URL.
 */
function logSideFetchOk(
  parallelId: Id<"selectorOptions">,
  sourceKind: BuildSourceKind,
  trace: SideFetchTrace,
  cards: number,
): void {
  console.log(
    JSON.stringify({
      msg: "parallel_fetch_ok",
      parallelId,
      sourceKind,
      side: trace.side,
      ...(trace.list ? { list: trace.list } : {}),
      elapsedMs: Date.now() - trace.startedAt,
      pages: trace.pages,
      slowestPageMs: trace.slowestPageMs,
      cards,
      ...(trace.sets !== undefined ? { sets: trace.sets } : {}),
    }),
  );
}

/**
 * NEO-321 follow-up — one line per side that failed, carrying why. The
 * adapter's message is scrubbed (no URL, token, cookie or credential key) and
 * truncated before it is logged; every other field is a number, a boolean or
 * a fixed tag.
 */
function logSideFetchFailed(
  parallelId: Id<"selectorOptions">,
  sourceKind: BuildSourceKind,
  trace: SideFetchTrace,
  failure: FetchFailure,
  message: string | undefined,
  threw: boolean,
): void {
  console.warn(
    JSON.stringify({
      msg: "parallel_fetch_failed",
      parallelId,
      sourceKind,
      side: trace.side,
      ...(trace.list ? { list: trace.list } : {}),
      reason: failure.kind,
      errorClass: classifyAdapterError(message) ?? failure.kind,
      ...(failure.httpStatus !== undefined ? { httpStatus: failure.httpStatus } : {}),
      timedOut: failure.timedOut,
      ...(failure.timeoutMs !== undefined ? { timeoutMs: failure.timeoutMs } : {}),
      ...(failure.reauthAttempted ? { reauthAttempted: true } : {}),
      elapsedMs: Date.now() - trace.startedAt,
      threw,
      ...(failure.requests !== undefined
        ? { requests: failure.requests, requestsOk: failure.requestsOk }
        : {}),
      ...(trace.sets !== undefined ? { sets: trace.sets, setsOk: trace.setsOk } : {}),
      ...(failure.pageStart !== undefined
        ? { failedPageStart: failure.pageStart, pagesOk: failure.pagesOk }
        : {}),
      pagesBefore: trace.pages,
      ...(message !== undefined ? { message: scrubLogText(message) } : {}),
    }),
  );
}

/** The audit line. Counts, sides and timing only — no names, no refs. */
function logBuild(
  parallelId: Id<"selectorOptions">,
  sourceKind: BuildSourceKind,
  result: BuildParallelResult,
  startedAt: number,
): void {
  console.log(
    JSON.stringify({
      msg: "parallel_checklist_built",
      parallelId,
      // NEO-321 — built from an insert or from the set's Base.
      sourceKind,
      status: result.status,
      copied: result.copied,
      notCopied: result.notCopied,
      unlinked: result.unlinked,
      ambiguous: result.ambiguous,
      earlierLinksMissing: result.earlierLinksMissing,
      stillListedNotRelinked: result.stillListedNotRelinked,
      legacyLinksRemoved: result.legacyLinksRemoved,
      skippedChangedSource: result.skippedChangedSource,
      // NEO-535 — a count only, never a title.
      ...(result.titlesToFix !== undefined ? { titlesToFix: result.titlesToFix } : {}),
      extraOnMarketplace: {
        bsc: result.extraOnMarketplace.bsc.count,
        sportlots: result.extraOnMarketplace.sportlots.count,
      },
      leftOutOnSource: result.leftOutOnSource.count,
      ...(result.copiedUnlisted ? { copiedUnlisted: true } : {}),
      sidesFetched: result.sidesFetched,
      sidesSkipped: result.sidesSkipped,
      rebuilt: result.rebuilt,
      // NEO-752 — what the build did, and how many cards an add-only run added.
      mode: result.mode ?? "rebuild",
      ...(result.added ? { added: result.added.count } : {}),
      blocked: result.status === "blocked",
      // Security 3 — a partial wipe is visible in the log, not only the UI.
      ...(result.deletedCount !== undefined
        ? { deletedCount: result.deletedCount, partialWipe: result.deletedCount > 0 }
        : {}),
      duration_ms: Date.now() - startedAt,
    }),
  );
}
