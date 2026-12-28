import { v, type Infer } from "convex/values";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import { requireAdmin, getCurrentUserIdentity, isAdminRole } from "./auth";
import { clearRecord } from "./checklistNameResolutions";
import {
  cardPlatformWireDataValidator,
  cardTeamLookupValidator,
  checklistConflictValidator,
  checklistPairRevertValidator,
  sourceNumbersValidator,
  checklistPairedRowValidator,
  marketplacePairViaValidator,
  publishedChecklistStoredRowValidator,
} from "./schema";
import { cardNumberStem } from "../lib/cards/variations";
// NEO-251 security review: the same two bounds the write path enforces, applied
// at this boundary too — see `startCandidateBatch`'s handler.
import { MAX_CARD_PLAYERS, MAX_CARD_TEAMS } from "./features/cardAttention";
import { MAX_PLAYER_NAME_LENGTH } from "../lib/players/name-limits";
import { MAX_CLAIMED_CHIPS, claimedChipTokens } from "./lib/cardAttributes";
import { mergeBscAttributeFill } from "./lib/bscAttributeFill";
// NEO-333 — the whole-name-first team match, through the one resolution the
// review gate and the commit prelude also use.
import { effectiveSetLeagueIds, setLeagueLoader } from "./lib/selectorLeagues";
import {
  findTeamsByFullName,
  findTeamsByLocation,
  PLACE_TEAM_SEARCH_HITS,
  resolveCardTeamName,
  resolveTeamForSetYear,
  TEAM_ERA_SCAN_LIMIT,
} from "./lib/teamRow";
import { pickPlaceTeam, placeTextOrNull } from "./lib/placeTeam";
import { nbCardChecklistRow } from "./lib/nbCardChecklistRow";
import { LEAF_READ_MAX_ROWS } from "./lib/publishedChecklistSections";

/**
 * NEO-591 — the longest number a candidate's `sourceNumbers` may carry per
 * source. A printed card number is a few characters ("OV-ANFI", "232C"); the
 * fetch clips to this and `startCandidateBatch` refuses a longer one.
 */
export const MAX_SOURCE_NUMBER_LENGTH = 64;

/**
 * NEO-591 — the longest team cell a candidate may carry: every team a card may
 * list at its name limit, a separator (" / ", ", ") between them, and room for
 * a "Prospect (...)" wrapper. A cell is the printed text of at most that many
 * teams, so a longer one is not ours.
 */
export const MAX_TEAM_CELL_LENGTH = MAX_CARD_TEAMS * (MAX_PLAYER_NAME_LENGTH + 3) + 16;
import { teamFullName } from "../lib/teams/team-name";
import { findSetForSelectorOption, findSetYearForSelectorOption } from "./lib/selectorAncestry";
import { findSportForSelectorOption } from "./cardChecklist";

/**
 * NEO-195 — the streaming half of a checklist fetch.
 *
 * `fetchCardChecklist` takes ~6 seconds to fetch both marketplaces and
 * reconcile, then ~74 more resolving one team per card against BSC. Blocking
 * the review modal on the whole thing meant 80 seconds of "Fetching…".
 *
 * These functions let the action publish its work as it goes: candidates are
 * written as soon as reconciliation produces them, and released to the modal
 * only once they are genuinely reviewable.
 *
 * ## What the gate actually guards — corrected 2026-08-28
 *
 * The first version withheld a card from the modal until its team resolved.
 * That was too strict, and it blocked the very work the streaming was for:
 *
 *   "this is why I want to start seeing the cards stream in so that as a user
 *    I can work through this while the teams stuff is still being sorted out"
 *
 * Both of the product owner's statements are right, because they are about
 * different decisions:
 *
 *   PAIRING   — "BSC #1b is SportLots #1 [ Sliding ]" — needs card numbers and
 *               descriptions. It does not need a team, and no pairing decision
 *               changes when one arrives.
 *   APPROVING — committing the checklist. Must not happen on incomplete data.
 *
 * Teams are consumed AFTER Confirm, by the entity-review wizard. So the honest
 * gate is on CONFIRM, not on visibility — and that gate already exists in
 * CardPairingModal (`isStreaming` disables the button; since NEO-341 it also
 * stays shut until this subscription shows `ready === total`, because the
 * action's promise resolves before the client has seen its last team writes).
 * Withholding rows on top of it bought nothing and cost the operator the head
 * start.
 *
 * Candidates are therefore released as soon as they are reconciled. `status`
 * still tracks whether a row's team has resolved, so the UI can show enrichment
 * in progress — it just no longer decides what may be seen. Since NEO-330 it is
 * per row (`pending` only while a lookup for THAT row is outstanding), so
 * `ready === total` means every team this fetch will produce has landed — the
 * signal the one-marketplace auto-keep path waits on before it commits.
 *
 * ## Stems still travel together
 *
 * A variation and the card it varies are written in the same batch and released
 * together, so a parent never appears without its variations. That matters for
 * pairing: you cannot sensibly link #1b while #1c is missing.
 */

const bucketValidator = v.union(
  v.literal("matched"),
  v.literal("bscOnly"),
  v.literal("slOnly"),
  // NEO-496 — a publisher checklist row no marketplace card matched. Its
  // `platformData` is `{}`; Keep makes a card from the row.
  v.literal("checklistOnly"),
);

/**
 * NEO-496 — how a card paired with a publisher-checklist row (Match Cards'
 * badge). `confidence` is set when the pair is not certain (a near name, or
 * numbers that differ, NEO-591); `checklistNumber` when the row's number is
 * not the one the card was fetched with ("NNO" for a no-number row; shown
 * beside the card's own number, never a conflict). Mirrors the schema field.
 */
export const checklistLinkValidator = v.object({
  via: v.union(
    v.literal("number"),
    v.literal("caseFolded"),
    v.literal("prefixStripped"),
    v.literal("player"),
    v.literal("playerName"),
    v.literal("playerFuzzy"),
    // NEO-591 — one row standing for several cards sharing its number's stem.
    v.literal("stem"),
  ),
  // NEO-591 — the row's index in the rows sent, set when several cards hold
  // the same row (see the schema field).
  rowKey: v.optional(v.number()),
  confidence: v.optional(v.number()),
  checklistNumber: v.optional(v.string()),
  /** The paired row and the card before it, for Match Cards' Unlink. */
  row: v.optional(checklistPairedRowValidator),
  revert: v.optional(checklistPairRevertValidator),
});

/**
 * NEO-335 — how a card's fetch-time BSC team lookup ended. See the field's
 * note on `checklistCandidates` in schema.ts. PR 451 adds "checklist": the
 * operator's publisher checklist answered it and BSC was not asked.
 */
const teamLookupValidator = cardTeamLookupValidator;

/**
 * NEO-251 — both marketplaces' player lists for one card, plus an optional
 * hint.
 *
 * `preferred` is evidence, never a decision: it is set only when the NB row
 * this card matches already carries SportLots' roster, which means an operator
 * settled it that way on an earlier sync. The modal still defaults to BSC and
 * still makes the operator choose — NB owns the answer.
 */
const playersConflictValidator = v.object({
  bsc: v.array(v.string()),
  sportlots: v.array(v.string()),
  preferred: v.optional(v.union(v.literal("bsc"), v.literal("sportlots"))),
});

// NEO-640 — defined in the schema beside the table that stores it, and
// re-exported for `fetchCardChecklist`'s reconcile.
export { marketplacePairViaValidator };

/** One candidate as the action hands it over. */
const candidateInputValidator = v.object({
  cardNumber: v.string(),
  cardName: v.string(),
  teams: v.optional(v.array(v.string())),
  players: v.optional(v.array(v.string())),
  attributes: v.optional(v.array(v.string())),
  isRookie: v.optional(v.boolean()),
  isRelic: v.optional(v.boolean()),
  // NEO-591 — the checklist's Prospect claim (see the schema note).
  isProspect: v.optional(v.boolean()),
  // NEO-715 — the checklist's manager claim (see the schema note).
  isManager: v.optional(v.boolean()),
  // NEO-743 — the checklist's card-type chips (see the schema note).
  chips: v.optional(v.array(v.string())),
  // NEO-591 — the row's team cell as printed, display only (see the schema note).
  teamCell: v.optional(v.string()),
  rawTeamName: v.optional(v.string()),
  printRun: v.optional(v.number()),
  // NEO-714 — print run that is not serial numbered ("PR25812").
  unnumberedPrintRun: v.optional(v.number()),
  autographType: v.optional(v.string()),
  cardVariation: v.optional(v.string()),
  // NEO-693 (Q6) — BSC's note behind an UER / ERR chip; offered at creation.
  cardError: v.optional(v.string()),
  isVariation: v.optional(v.boolean()),
  platformData: cardPlatformWireDataValidator,
  // NEO-199 — set only when BSC and SportLots name this card differently, which
  // on a real set is a handful of rows out of ~900.
  nameConflict: v.optional(
    v.object({ bsc: v.string(), sportlots: v.string() }),
  ),
  // NEO-251 — the same, for the player LIST. `nameConflict` is about the card's
  // title; this is about who the card says is on it, which is a separate field
  // that fails separately (BSC sends a structured array, SportLots one subject
  // string that `parseSlSubjects` splits). Count- and length-bounded by
  // `startCandidateBatch`'s handler, not by this validator — see there.
  playersConflict: v.optional(playersConflictValidator),
  // PR 451 (NEO-478) — the publisher checklist disagrees with the marketplace
  // on this card (see the schema note). Bounded in the handler like
  // `playersConflict`.
  checklistConflict: v.optional(checklistConflictValidator),
  // PR 451 (NEO-478) — "checklist" when the card's team came from the
  // publisher checklist at fetch (written `ready`, no BSC lookup). The BSC
  // outcomes are still written by `resolveCandidateTeams`.
  teamLookup: v.optional(teamLookupValidator),
  bucket: bucketValidator,
  // NEO-496 — see `checklistLinkValidator`.
  checklistLink: v.optional(checklistLinkValidator),
  // NEO-591 — the numbers each source printed, for a pair made by name whose
  // numbers differ. Held to `MAX_SOURCE_NUMBER_LENGTH` by `startCandidateBatch`.
  sourceNumbers: v.optional(sourceNumbersValidator),
  // NEO-591 (variations) — a variation card created from a checklist row;
  // the client seeds it as Keeping (see the schema field).
  preKept: v.optional(v.literal(true)),
  // NEO-591 — see the schema fields.
  numberMinted: v.optional(v.literal(true)),
  variationGroup: v.optional(v.string()),
  // NEO-779 — link mode: the existing NB card this candidate pairs with (see
  // the schema note). Stored by the insert's spread.
  nbCardId: v.optional(v.id("cardChecklist")),
  confidence: v.optional(v.number()),
  // NEO-640 — see the schema note.
  pairedBy: v.optional(marketplacePairViaValidator),
  /**
   * NEO-330 / NEO-341 — this card is waiting on a BSC team lookup the action
   * is about to run, so it is written `pending` and `resolveCandidateTeams`
   * flips it. `false` writes it `ready`: its team is already known (or there
   * is no BSC ref to look one up by), and holding it `pending` would keep
   * `ready` below `total` forever — which is exactly why the client could not
   * use `ready === total` as its "every team has landed" signal before this.
   * Absent keeps the old batch-wide rule (`readyImmediately`); see
   * `initialCandidateStatus`. An input flag only: it describes the write, not
   * the card, and is never stored on the row.
   */
  teamPending: v.optional(v.boolean()),
});

/**
 * NEO-330 — the status a candidate row is written with.
 *
 * Per ROW, not per batch. The batch-wide `readyImmediately` wrote every row
 * `pending` whenever ANY row needed a lookup, while `resolveCandidateTeams`
 * only ever flips the rows it looked up — so a row whose team was already
 * parsed, or a SportLots-only row with no BSC ref to look up, stayed `pending`
 * for the life of the batch and `ready` could never reach `total`. That made
 * `ready` unusable as "every team this fetch is going to have has landed",
 * which is exactly what the one-marketplace auto-keep path needs to wait on: an
 * action's promise resolves before the client's subscription shows the
 * action's last writes, so a count the pre-patch snapshot already satisfies
 * (`total`) cannot tell the client the teams are in.
 *
 * The per-row flag wins when the caller sends it. A caller that does not
 * (every caller before NEO-330, and the tests that predate it) gets the old
 * batch-wide answer, so `readyImmediately` keeps its meaning.
 */
export function initialCandidateStatus(
  teamPending: boolean | undefined,
  readyImmediately: boolean,
): "pending" | "ready" {
  if (teamPending !== undefined) {
    return teamPending ? "pending" : "ready";
  }
  return readyImmediately ? "ready" : "pending";
}


/**
 * NEO-294 — how many candidate rows ONE transaction may write or clear.
 *
 * ## The failure this exists to stop
 *
 * Convex counts one system operation per CALL — an index read, an insert, a
 * delete, a `scheduler.runAfter` — and `startCandidateBatch` made one per
 * CARD, twice: it deleted the operator's previous rows and then inserted the
 * new ones, in a single transaction. On a ~900-card set (2024 Topps Chrome,
 * the shape the seed job syncs) a re-sync is
 *
 *   1 index read + ~900 deletes + ~900 inserts ≈ 1,801 operations
 *
 * against the ceiling `CARDS_PER_COMMIT_CHUNK` (selectorOptions.ts) measured
 * from the same Convex error in NEO-189: ~900 is comfortable, ~1,800 strains,
 * ~4,000 fails outright. The whole candidate array arrives in ONE
 * `ctx.runMutation` from `fetchCardChecklist`, and that caller does not chunk,
 * so nothing was bounding it.
 *
 * ## The page, and the arithmetic
 *
 * 700 rows per transaction, plus the one index read that produced the page and
 * the one `scheduler.runAfter` that continues the chain, is ~702 — ~22%
 * headroom under the comfortable ceiling. The clear and the write are separate
 * phases with separate pages, which is most of the fix on its own: the
 * measured worst case stops being 1,801 operations and becomes two
 * transactions of ~901 even before either is paged.
 *
 * ## Why the chain is scheduled rather than driven by the caller
 *
 * `createSetsFromSlRoots`' chunking is the caller-driven precedent, and it
 * would be the better shape here too — but the caller lives in
 * `selectorOptions.ts` and the loop belongs with the data it walks. A
 * `runAfter(0)` chain gets the same bound with the same convergence: the CLEAR
 * runs to completion before the first row is written (so the modal never
 * interleaves two runs, which is what the clear is for), each page commits on
 * its own, and `from` names the next candidate so a replayed page re-writes
 * nothing.
 *
 * Nothing downstream observes the split. The auto-keep path already polls
 * `getReadyCandidates` until `total` equals the count the action reported
 * (`CardChecklist.awaitStreamedBatch`, 30s budget) before it commits anything,
 * and the pairing modal's Confirm waits for that same count too. Both also
 * wait for this run's batch (the action's `candidateBatchId`) to show `ready`
 * at or past the action's `readyAfterTeams` (NEO-333) AND every row `ready`
 * (NEO-330 / NEO-341), so the team lookup's writes — including a retry that
 * lands after the action returned — are on the client before anything is
 * committed. The
 * one ordering that had to be made explicit is the team lookup's — see
 * `resolveCandidateTeams`, which now retries a card whose row this chain had
 * not reached yet.
 */
export const CHECKLIST_CANDIDATE_PAGE = 700;

/**
 * NEO-294 — `startCandidateBatch`'s own arguments, so the page writer and the
 * continuation it schedules are typed from one place rather than from a
 * hand-copied shape that could drift from the validator.
 */
type StartCandidateBatchArgs = {
  selectorOptionId: Id<"selectorOptions">;
  batchId: string;
  userId: string;
  candidates: Array<Infer<typeof candidateInputValidator>>;
  readyImmediately: boolean;
  from?: number;
};

/**
 * NEO-294 — delete one page of an operator's candidate rows on a row, and say
 * whether more remain.
 *
 * The single body behind `startCandidateBatch`'s clear, `discardCandidates`
 * and the scheduled tail of both, so the three cannot drift on what "this
 * operator's rows on this selectorOption" means — the scoping NEO-195's
 * follow-up added after an unscoped clear destroyed a second admin's in-flight
 * review.
 *
 * Reads one row PAST the page so `hasMore` comes from the same query rather
 * than a second one. Private, and assumes its caller has gated itself.
 */
async function clearCandidatePage(
  ctx: MutationCtx,
  selectorOptionId: Id<"selectorOptions">,
  userId: string,
): Promise<{ cleared: number; hasMore: boolean }> {
  const rows = await ctx.db
    .query("checklistCandidates")
    .withIndex("by_selector_option_and_user", (q) =>
      q.eq("selectorOptionId", selectorOptionId).eq("createdByUserId", userId),
    )
    .take(CHECKLIST_CANDIDATE_PAGE + 1);
  const page = rows.slice(0, CHECKLIST_CANDIDATE_PAGE);
  for (const row of page) await ctx.db.delete(row._id);
  return { cleared: page.length, hasMore: rows.length > page.length };
}

/**
 * NEO-294 — finish a clear that ran out of transaction. Chains until the
 * operator's rows on this selectorOption are gone.
 *
 * Internal and unscoped by identity on purpose: it is the tail of a decision an
 * admin already made and a gate already checked, and it can only ever delete
 * rows for the (selectorOption, operator) pair the caller named.
 */
export const clearCandidatesTail = internalMutation({
  args: {
    selectorOptionId: v.id("selectorOptions"),
    userId: v.string(),
  },
  returns: v.object({ cleared: v.number(), hasMore: v.boolean() }),
  handler: async (ctx, args) => {
    const result = await clearCandidatePage(
      ctx,
      args.selectorOptionId,
      args.userId,
    );
    if (result.hasMore) {
      await ctx.scheduler.runAfter(
        0,
        internal.checklistCandidates.clearCandidatesTail,
        { selectorOptionId: args.selectorOptionId, userId: args.userId },
      );
    }
    return result;
  },
});

/**
 * Open a batch: drop anything left from THIS OPERATOR's previous run on this
 * row, then write every candidate — `pending` if it awaits a BSC team lookup,
 * `ready` if not (NEO-330 / NEO-341, `teamPending` and
 * `initialCandidateStatus`).
 *
 * Clearing first is deliberate. A re-sync before the operator cancelled would
 * otherwise leave two runs' candidates interleaved in the modal, and the older
 * ones would reference marketplace state that no longer exists.
 *
 * ## Why the clear is scoped to the caller — NEO-195 follow-up
 *
 * "A run" belongs to an operator, not to a selectorOption. The first version
 * cleared every row for the selectorOption regardless of who wrote it, so two
 * admins syncing the same set concurrently destroyed each other's work: A's
 * fetch deleted B's in-flight rows, B's modal emptied mid-review, and B lost a
 * 900-card reconciliation with no error to explain it. `createdByUserId` was
 * already written on every row and never read — the scoping was intended and
 * missed.
 *
 * Scoping keeps the original intent intact (a second run by the SAME operator
 * still replaces their own previous batch) and drops only the collateral.
 *
 * ## NEO-294 — two bounded phases, and the clear still goes first
 *
 * See `CHECKLIST_CANDIDATE_PAGE` for the arithmetic. `from` is the index of
 * the next candidate to write and is absent on the caller's own invocation;
 * the CLEAR is finished before the first row is written, because a modal
 * showing two runs' candidates interleaved is the failure the clear exists to
 * prevent and a half-cleared table is exactly that. The bounds are per
 * TRANSACTION, not per batch: nothing is ever dropped, and `hasMore` says
 * whether a continuation is on its way.
 */
export const startCandidateBatch = internalMutation({
  args: {
    selectorOptionId: v.id("selectorOptions"),
    batchId: v.string(),
    userId: v.string(),
    candidates: v.array(candidateInputValidator),
    // Whether every card's team is already known. When false the rows are still
    // shown — see the note above — and a row carries `pending` until enrichment
    // reaches it. NEO-330 / NEO-341: a candidate's own `teamPending` overrides
    // this for that row — see `initialCandidateStatus`.
    readyImmediately: v.boolean(),
    // NEO-294 — the index of the first candidate THIS call writes. Absent
    // starts at the head and clears the operator's previous run first.
    from: v.optional(v.number()),
  },
  returns: v.object({
    written: v.number(),
    cleared: v.number(),
    // NEO-294 — true when a scheduled continuation is carrying the rest.
    hasMore: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const from = args.from ?? 0;

    // NEO-251 (security review) — bound every name on a candidate before any of
    // it is stored.
    //
    // The same numbers the WRITE path enforces (`MAX_CARD_PLAYERS`,
    // `MAX_CARD_TEAMS`, `MAX_PLAYER_NAME_LENGTH`), applied here because this is
    // a DIFFERENT boundary from the commit's: a candidate row is written once
    // and then read back into an operator's browser on every tick of a reactive
    // subscription, so an adapter regression that turned one subject string
    // into hundreds of "names" would be paid for on every one of those reads,
    // on every row of a ~900-card batch — long before anything reached a
    // commit, and whether or not the operator ever pressed Confirm.
    //
    // `players` and `teams` are bounded as well as the conflict arrays. They
    // are the same shape from the same source (an adapter parsing a marketplace
    // page), they are stored in the same row, and they are read back on the
    // same subscription — bounding only the conflict would have left the larger
    // and far more common field open.
    //
    // The whole batch is REFUSED rather than trimmed. A truncated roster is a
    // wrong roster that looks right, and this is the field a listing's players
    // are generated from; a failed fetch is recoverable, silently listing the
    // wrong player is not. Reported by COUNT and by LENGTH, never by echoing a
    // name (the `players.ts` convention) — the card number is NB's own value.
    const assertNames = (
      cardNumber: string,
      names: string[],
      max: number,
      /** What is being counted: "players", "bsc players in its roster conflict". */
      subject: string,
      /** The noun in the limit phrase and the name message: "player" / "team". */
      unit: string,
    ) => {
      if (names.length > max) {
        throw new Error(
          `startCandidateBatch: card #${cardNumber} carries ${names.length} ${subject}, above the ${max}-${unit} limit`,
        );
      }
      for (const name of names) {
        if (name.length > MAX_PLAYER_NAME_LENGTH) {
          throw new Error(
            `startCandidateBatch: card #${cardNumber} carries a ${unit} name of ${name.length} characters; the limit is ${MAX_PLAYER_NAME_LENGTH}.`,
          );
        }
      }
    };

    for (const c of args.candidates) {
      assertNames(
        c.cardNumber,
        c.players ?? [],
        MAX_CARD_PLAYERS,
        "players",
        "player",
      );
      assertNames(c.cardNumber, c.teams ?? [], MAX_CARD_TEAMS, "teams", "team");
      // The listed-team hint comes back from the client on a public commit
      // arg, so it is held to a name's length.
      assertNames(
        c.cardNumber,
        [c.rawTeamName].filter((n): n is string => n !== undefined),
        1,
        "listed team names",
        "team",
      );
      // PR 451 — the checklist conflict's four lists, on the same terms.
      const checklist = c.checklistConflict;
      if (checklist) {
        for (const side of ["marketplace", "checklist"] as const) {
          assertNames(
            c.cardNumber,
            checklist.players?.[side] ?? [],
            MAX_CARD_PLAYERS,
            `${side} players in its checklist conflict`,
            "player",
          );
          assertNames(
            c.cardNumber,
            checklist.teams?.[side] ?? [],
            MAX_CARD_TEAMS,
            `${side} teams in its checklist conflict`,
            "team",
          );
        }
      }
      // NEO-591 — the printed team cell is display-only, but it is stored and
      // read back on the same subscription as the names, so it is bounded too.
      if (c.teamCell !== undefined && c.teamCell.length > MAX_TEAM_CELL_LENGTH) {
        throw new Error(
          `startCandidateBatch: card #${c.cardNumber.slice(0, MAX_SOURCE_NUMBER_LENGTH)} carries a team cell of ${c.teamCell.length} characters; the limit is ${MAX_TEAM_CELL_LENGTH}.`,
        );
      }
      // NEO-743 — a claimed chip is a card-type chip or (NEO-915) a tag a name's
      // end can hold, and there are only so many; refused whole, as at upload.
      if (c.chips !== undefined) {
        if (c.chips.length > MAX_CLAIMED_CHIPS) {
          throw new Error(
            `startCandidateBatch: card #${c.cardNumber.slice(0, MAX_SOURCE_NUMBER_LENGTH)} claims ${c.chips.length} tags; the limit is ${MAX_CLAIMED_CHIPS}.`,
          );
        }
        if (claimedChipTokens(c.chips).unknown > 0) {
          throw new Error(
            `startCandidateBatch: card #${c.cardNumber.slice(0, MAX_SOURCE_NUMBER_LENGTH)} claims a tag NeonBinder cannot read.`,
          );
        }
      }
      // NEO-591 — the numbers each source printed, held to a card number's
      // length like every other string that comes from a marketplace page.
      for (const printed of Object.values(c.sourceNumbers ?? {})) {
        if (printed !== undefined && printed.length > MAX_SOURCE_NUMBER_LENGTH) {
          throw new Error(
            `startCandidateBatch: card #${c.cardNumber.slice(0, MAX_SOURCE_NUMBER_LENGTH)} carries a source number of ${printed.length} characters; the limit is ${MAX_SOURCE_NUMBER_LENGTH}.`,
          );
        }
      }
      const conflict = c.playersConflict;
      if (!conflict) continue;
      for (const side of ["bsc", "sportlots"] as const) {
        assertNames(
          c.cardNumber,
          conflict[side],
          MAX_CARD_PLAYERS,
          `${side} players in its roster conflict`,
          "player",
        );
      }
    }

    /*
     * NEO-294 — PHASE 1, and only on the first call: drop what THIS OPERATOR
     * left behind on this row.
     *
     * Scoped to the caller: another operator's in-flight batch on this same row
     * is not stale, it is someone else's live review.
     *
     * The clear finishes before ANY row of the new batch is written. That is
     * what keeps the page read below unambiguous — no row of `args.batchId`
     * exists yet, so everything the index returns is genuinely stale — and it
     * is what the clear is for in the first place: a modal showing two runs'
     * candidates interleaved, the older ones pointing at marketplace state
     * that no longer exists.
     */
    if (from === 0) {
      const { cleared, hasMore } = await clearCandidatePage(
        ctx,
        args.selectorOptionId,
        args.userId,
      );
      if (hasMore) {
        // Still clearing. Re-enter at `from: 0` rather than moving on, so the
        // write phase cannot start on a half-cleared table.
        await ctx.scheduler.runAfter(
          0,
          internal.checklistCandidates.startCandidateBatch,
          { ...args, from: 0 },
        );
        return { written: 0, cleared, hasMore: true };
      }
      return await writeCandidatePage(ctx, args, 0, cleared);
    }
    return await writeCandidatePage(ctx, args, from, 0);
  },
});

/**
 * NEO-294 — PHASE 2: write one page of candidates and hand the rest to the
 * scheduler.
 *
 * Split out so the two entry points into it (the first call, once its clear
 * has finished, and every continuation) cannot drift on what a page is or on
 * when the chain stops.
 *
 * `from` is an index into an array the caller re-passes unchanged rather than
 * a cursor into the table, so there is nothing to go stale between links. A
 * page is a Convex transaction: it committed or it wrote nothing, and the
 * scheduler runs each link once — so there is no half-written page to
 * reconcile. The recovery path for a chain that dies is the ENTRY point, which
 * clears this operator's rows before it writes anything; re-running the fetch
 * can never leave two copies of a card.
 */
async function writeCandidatePage(
  ctx: MutationCtx,
  args: StartCandidateBatchArgs,
  from: number,
  cleared: number,
): Promise<{ written: number; cleared: number; hasMore: boolean }> {
  /*
   * NEO-294 — a continuation whose batch is GONE writes nothing.
   *
   * Paging opened one window the single-transaction version could not have: a
   * link of an abandoned chain landing after the operator has cancelled, or
   * after their next sync cleared the table and started a new batch. Without
   * this, those rows would be inserted into a dead batch and surface in
   * `getReadyCandidates` beside the live one — the interleaving the clear
   * exists to prevent, arriving through the back door.
   *
   * One index read, on continuations only, so the ordinary single-page batch
   * pays nothing. `from > 0` is exactly "somebody wrote page zero", so an
   * empty batch here means it was cleared rather than never started.
   */
  if (from > 0) {
    const alive = await ctx.db
      .query("checklistCandidates")
      .withIndex("by_batch", (q) => q.eq("batchId", args.batchId))
      .first();
    if (alive === null) {
      // Counts and a batch id only — never a card name. See observability.ts.
      console.warn(
        JSON.stringify({
          msg: "checklist_candidate_batch_abandoned",
          batchId: args.batchId,
          from,
        }),
      );
      return { written: 0, cleared, hasMore: false };
    }
  }

  const page = args.candidates.slice(from, from + CHECKLIST_CANDIDATE_PAGE);
  const now = Date.now();
  for (const { teamPending, ...c } of page) {
    await ctx.db.insert("checklistCandidates", {
      ...c,
      // NEO-743 — stored canonical (trimmed, upper-cased, deduped, in chip
      // order), whatever form the caller sent; the refusals above already ran.
      ...(c.chips !== undefined ? { chips: claimedChipTokens(c.chips).tokens } : {}),
      selectorOptionId: args.selectorOptionId,
      batchId: args.batchId,
      createdByUserId: args.userId,
      stem: cardNumberStem(c.cardNumber),
      // NEO-330 / NEO-341 — per row when the caller says which rows await a
      // lookup, so `ready === total` means "every lookup this fetch owes has
      // landed"; see `initialCandidateStatus`.
      status: initialCandidateStatus(teamPending, args.readyImmediately),
      lastUpdated: now,
    });
  }
  const next = from + page.length;
  const hasMore = next < args.candidates.length;
  if (hasMore) {
    await ctx.scheduler.runAfter(
      0,
      internal.checklistCandidates.startCandidateBatch,
      { ...args, from: next },
    );
  }
  return { written: page.length, cleared, hasMore };
}

/**
 * NEO-333 — which team names a candidate card carries: BSC's WHOLE value, or
 * its comma split.
 *
 * Whole-name first (Jason, 2026-10-10). A comma is not a reliable team
 * separator: real team names and aliases carry one ("Korea, South", "Scranton,
 * Wilkes-Barre RailRiders"). So when the raw string matches ANY existing team
 * row in the sport — by name or alias, through `resolveTeamForSetYear`, the
 * year-only reading of the card rule (`resolveCardTeamName`) that the review
 * gate and the commit prelude apply with the cards' players — the card carries
 * that one string. Exactly one row: both later
 * passes find it by that string. Several rows the year cannot separate: the
 * gate asks the operator which era, as it does for any name. Only when the
 * whole string matches NOTHING does the card carry the split parts; any part
 * NB does not hold goes to review, and the operator can then add an alias.
 *
 * The match is only attempted when it could change the answer: a value with
 * no comma splits to itself, and resolving it here would be a second read for
 * the answer the gate reaches anyway.
 *
 * Bounds: the split is refused, not trimmed — an over-cap list or an
 * over-length part (only reachable by a caller that skipped the adapter)
 * yields no teams, the same rule `startCandidateBatch` applies to `teams`.
 * An over-length raw string is never matched.
 */
async function chooseCandidateTeams(
  ctx: QueryCtx | MutationCtx,
  rawTeamName: string | undefined,
  teamNames: string[] | undefined,
  scope: () => Promise<{
    sportId: Id<"selectorOptions"> | undefined;
    setYear: number | undefined;
  }>,
): Promise<string[] | undefined> {
  const raw = rawTeamName?.trim() ?? "";
  const parts = (teamNames ?? []).map((n) => n.trim()).filter(Boolean);
  const splitIsJustRaw = parts.length === 1 && parts[0] === raw;
  if (raw && !splitIsJustRaw && raw.length <= MAX_PLAYER_NAME_LENGTH) {
    const { sportId, setYear } = await scope();
    if (sportId) {
      const { teamId, candidates } = await resolveTeamForSetYear(
        ctx,
        sportId,
        raw,
        setYear,
        {
          // NEO-307: a SET year — a card can show a team's past. Must agree
          // with the gate and the prelude, which pass the same option.
          allowPastEra: true,
        },
      );
      // ANY row answering to the whole string makes it one team, even when
      // the year cannot pick between several (or the only row is a later
      // era). The card keeps the raw string so the gate asks ITS question —
      // which era — instead of this cutting a known name at its comma and the
      // wizard offering two teams nobody meant.
      if (teamId || candidates.length > 0) return [raw];
    }
  }
  if (
    parts.length === 0 ||
    parts.length > MAX_CARD_TEAMS ||
    parts.some((n) => n.length > MAX_PLAYER_NAME_LENGTH)
  ) {
    return undefined;
  }
  return parts;
}

/**
 * NEO-335 — the raw value a candidate row keeps beside `teams`, or
 * `undefined` when there is nothing to keep.
 *
 * Kept only when `teams` does not already say it: a split card carries the
 * parts and a refused (over-cap) split carries nothing, and in both the commit
 * would otherwise hint with something other than what BSC listed. When the
 * card carries exactly the raw string (no comma, or a whole-name match) the
 * row stays as it was, so ~every card in a set pays no extra wire.
 *
 * Bounded by the cap the adapter applies (`MAX_PLAYER_NAME_LENGTH`, security
 * review N1 on NEO-333): dropped above it, never truncated — a truncated
 * string is a listing nobody wrote. The adapter already drops it; this is the
 * writer not trusting its internal caller, because the row is handed to the
 * client and comes back on a public commit arg.
 */
function candidateRawTeamHint(
  rawTeamName: string | undefined,
  teams: string[] | undefined,
): string | undefined {
  const raw = rawTeamName?.trim() ?? "";
  if (!raw || raw.length > MAX_PLAYER_NAME_LENGTH) return undefined;
  if (teams?.length === 1 && teams[0] === raw) return undefined;
  return raw;
}

/**
 * Attach resolved team names to the cards a lookup chunk covered, then release
 * every stem group that is now complete.
 *
 * Called once per chunk, so the modal fills in progressively rather than all at
 * once at the end.
 *
 * A card whose lookup came back EMPTY is still resolved — BSC genuinely has no
 * team for it (an insert, a checklist card). Marking it ready is correct;
 * leaving it pending would strand the row and, with group gating, its whole
 * stem.
 *
 * ## NEO-294 — one retry for a row the write chain has not reached
 *
 * `startCandidateBatch` now writes a very large batch across more than one
 * transaction (see `CHECKLIST_CANDIDATE_PAGE`), so for the first few
 * milliseconds of a >700-card sync a `bscRef` this chunk resolved may belong
 * to a row that does not exist yet. Silently skipping it — which is what the
 * `if (!row) continue` below does, and rightly, for a row a Cancel deleted —
 * would lose that card's team with no trace, and nothing re-asks BSC.
 *
 * So a miss is retried ONCE, after a short delay, for exactly the refs that
 * missed. The gap it has to cover is tiny and the margin is large: the write
 * chain is `runAfter(0)` links of ~700 inserts, while the caller only reaches
 * this mutation after a real BSC round trip for 50 cards (~4s on the measured
 * ~74s/900-card enrichment). One retry, never a loop — if the row is still
 * absent it was deleted, not late, and the count is reported rather than
 * retried forever.
 */
export const resolveCandidateTeams = internalMutation({
  args: {
    batchId: v.string(),
    // bsc ref → the card's team value. NEO-333: BOTH forms — BSC's raw,
    // unsplit string and the adapter's comma split. The raw string wins when
    // it names an existing team (see `chooseCandidateTeams`). A ref present
    // with neither resolved to "no team".
    //
    // NEO-335 — `teamLookup` says whether that "no team" was BSC's ANSWER or a
    // call that failed, and is recorded on the row so it can ride to the commit
    // (see the schema note). Optional so a caller that predates it is
    // unchanged: absent records nothing, and the commit then queues the card
    // for the background lookup exactly as it always did.
    resolved: v.array(
      v.object({
        bscRef: v.string(),
        rawTeamName: v.optional(v.string()),
        teamNames: v.optional(v.array(v.string())),
        teamLookup: v.optional(teamLookupValidator),
        // NEO-790 — the card's attribute tokens from the same answer (the
        // card-listing list plus what its team text carried, "PR5493" or
        // "LL"). Raw BSC tokens, bounded and read by `mergeBscAttributeFill`,
        // the fill the background lane uses: fill-empty onto the candidate.
        attributeTokens: v.optional(v.array(v.string())),
      }),
    ),
    // NEO-294 — set on the one retry, so a miss cannot reschedule forever.
    retry: v.optional(v.boolean()),
  },
  returns: v.object({
    patched: v.number(),
    released: v.number(),
    // NEO-294 — refs this call found no row for. Retried once (see above) and
    // then reported.
    missing: v.number(),
    // NEO-333 — the batch's `ready` count as this call commits it. The fetch
    // hands the LAST one back to the client as its team fence: see
    // `readyAfterTeams` on `fetchCardChecklist`.
    ready: v.number(),
  }),
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("checklistCandidates")
      .withIndex("by_batch", (q) => q.eq("batchId", args.batchId))
      .collect();

    // NEO-330 / NEO-341 — EVERY row carrying a ref, not the last one seen. A
    // ref is BSC's own card id and is normally unique in a batch, but nothing
    // guarantees it, and now that `ready === total` is the client's "every
    // lookup has landed" signal (the auto-keep wait and the dialog's Confirm),
    // a second row left `pending` would hold that run until it times out. Both
    // rows asked BSC the same question; both get the answer.
    const byBscRef = new Map<string, Array<(typeof rows)[number]>>();
    for (const r of rows) {
      const ref = r.platformData.bsc?.ref;
      if (!ref) continue;
      const list = byBscRef.get(ref);
      if (list) list.push(r);
      else byBscRef.set(ref, [r]);
    }

    // NEO-330 (security review) — one answer per ref BEFORE the patch loop.
    // Every row sharing a ref is patched for each entry naming it, so k rows
    // and k entries for one ref used to cost k² writes, with k set by
    // marketplace data. The caller sends one entry per looked-up CARD, which
    // repeats a ref exactly when the rows share it. Entries for one ref come
    // from one lookup and agree; if two ever disagree, neither is written —
    // the row goes `ready` with no team and the operator picks (root
    // CLAUDE.md, invariant 8: a guess is never made between two claims).
    //
    // NEO-333 — an answer is BOTH forms (raw string + split); two entries
    // agree only when both forms do. `undefined` marks a disagreement.
    type ResolvedEntry = (typeof args.resolved)[number];
    // NEO-335 — and `teamLookup`: an "answered: no team" and a "failed" for
    // one ref are not the same claim, so neither is written.
    const answerKey = (e: ResolvedEntry) =>
      JSON.stringify([
        e.rawTeamName ?? null,
        e.teamNames ?? null,
        e.teamLookup ?? null,
        e.attributeTokens ?? null,
      ]);
    const answerByRef = new Map<string, ResolvedEntry | undefined>();
    for (const entry of args.resolved) {
      if (!answerByRef.has(entry.bscRef)) {
        answerByRef.set(entry.bscRef, entry);
      } else {
        const prior = answerByRef.get(entry.bscRef);
        if (prior && answerKey(prior) !== answerKey(entry)) {
          answerByRef.set(entry.bscRef, undefined);
        }
      }
    }

    const touchedStems = new Set<string>();
    /** NEO-294 — refs with no row yet; see the retry note above. */
    const missed: Array<(typeof args.resolved)[number]> = [];
    let patched = 0;
    // NEO-333 — the set's sport and year, read once per call (every row in a
    // batch belongs to one selectorOption) and only if some card needs a
    // whole-name match. `undefined` sport = no whole-name match possible.
    let teamScope:
      | { sportId: Id<"selectorOptions"> | undefined; setYear: number | undefined }
      | undefined;
    for (const [bscRef, entry] of answerByRef) {
      const matching = byBscRef.get(bscRef);
      if (!matching) {
        // Forwarded as received — raw string and `teamLookup` included — so
        // the retry decides exactly what this pass would have. A disagreement
        // travels as the bare ref: no team, never one side of it, and no
        // `teamLookup`, so the commit queues the card for the background
        // lookup exactly as an older caller's would be.
        missed.push(entry ?? { bscRef });
        continue;
      }
      // One choice per ref (NEO-330 dedupe): every row sharing the ref asked
      // BSC the same question, so they share the one answer.
      const scopeRow = matching[0];
      const teams = entry
        ? await chooseCandidateTeams(
            ctx,
            entry.rawTeamName,
            entry.teamNames,
            async () => {
              if (!teamScope) {
                teamScope = {
                  sportId: await findSportForSelectorOption(
                    ctx,
                    scopeRow.selectorOptionId,
                  ),
                  setYear: await findSetYearForSelectorOption(
                    ctx,
                    scopeRow.selectorOptionId,
                  ),
                };
              }
              return teamScope;
            },
          )
        : undefined;
      const rawTeamName = entry
        ? candidateRawTeamHint(entry.rawTeamName, teams)
        : undefined;
      for (const row of matching) {
        // NEO-790 — the same fill-empty the background lane applies to a
        // stored card: a token BSC printed only in this card's team value
        // (a print run, a chip) reaches the candidate now, not a lane later.
        const attributeFill =
          entry?.attributeTokens !== undefined && entry.attributeTokens.length > 0
            ? mergeBscAttributeFill(row, { tokens: entry.attributeTokens })
            : undefined;
        const storedAttributes = row.attributes ?? [];
        await ctx.db.patch(row._id, {
          ...(attributeFill &&
          (attributeFill.merged.length !== storedAttributes.length ||
            attributeFill.merged.some((t, i) => t !== storedAttributes[i]))
            ? { attributes: attributeFill.merged }
            : {}),
          ...(attributeFill &&
          row.printRun === undefined &&
          attributeFill.printRun !== undefined
            ? { printRun: attributeFill.printRun }
            : {}),
          ...(attributeFill &&
          row.unnumberedPrintRun === undefined &&
          attributeFill.unnumberedPrintRun !== undefined
            ? { unnumberedPrintRun: attributeFill.unnumberedPrintRun }
            : {}),
          // An empty result is an answer, not a failure — see the note above.
          // So is a refused split or a disagreement (`undefined`): the row is
          // settled with no team, and the operator picks one in review —
          // never a guess here.
          // A FAILED lookup never carries a value (the adapter blanks both
          // forms), so this cannot attach a team the call did not return.
          ...(teams ? { teams } : {}),
          // NEO-335 — BSC's unsplit value, for the commit's "Listed as:" hint.
          // See `candidateRawTeamHint`.
          ...(rawTeamName ? { rawTeamName } : {}),
          // NEO-335 — the row is `ready` either way (a failed lookup must not
          // strand its stem), so `teamLookup` is what keeps the two apart.
          ...(entry?.teamLookup ? { teamLookup: entry.teamLookup } : {}),
          status: "ready",
          lastUpdated: Date.now(),
        });
        touchedStems.add(row.stem);
        patched++;
      }
    }

    // Release whole stems only. A stem is complete when nothing in it is still
    // pending — which includes rows this chunk never touched.
    const fresh = await ctx.db
      .query("checklistCandidates")
      .withIndex("by_batch", (q) => q.eq("batchId", args.batchId))
      .collect();
    const pendingByStem = new Set(
      fresh.filter((r) => r.status === "pending").map((r) => r.stem),
    );
    let released = 0;
    for (const stem of touchedStems) {
      if (!pendingByStem.has(stem)) released++;
    }
    const ready = fresh.filter((r) => r.status === "ready").length;

    /*
     * NEO-294 — the one retry. `args.retry` marks the retry itself, so this
     * can never chain: a ref still missing on the second pass belongs to a row
     * that was deleted, not to one that is late.
     *
     * The delay is what makes it worth doing at all — `runAfter(0)` would land
     * in the same millisecond the write chain is still in.
     */
    const RETRY_MS = 1_000;
    if (missed.length > 0 && args.retry !== true) {
      await ctx.scheduler.runAfter(
        RETRY_MS,
        internal.checklistCandidates.resolveCandidateTeams,
        { batchId: args.batchId, resolved: missed, retry: true },
      );
    } else if (missed.length > 0) {
      // Counts and a batch id only — never a card name. See observability.ts.
      console.warn(
        JSON.stringify({
          msg: "checklist_candidate_team_unmatched",
          batchId: args.batchId,
          missing: missed.length,
        }),
      );
    }
    return { patched, released, missing: missed.length, ready };
  },
});

/**
 * PR 451 (NEO-478) — the publisher checklist's team texts, through the SAME
 * whole-name-first resolution BSC's raw value takes (`chooseCandidateTeams`):
 * a text that names an existing team row in the set's sport (by name or
 * alias, any era the set year allows) stays whole ("Korea, South"); any other
 * text is split on commas. Each answer is aligned with `texts`: the names the
 * card carries for that text, or `null` when its split is refused (over the
 * team cap or an over-length part), which the caller treats as no team from
 * the checklist.
 *
 * Only texts carrying a comma need asking: any other text splits to itself.
 * Internal: `fetchCardChecklist` calls it from behind its own `requireAdmin`.
 *
 * At most `MAX_CHECKLIST_TEAM_TEXTS` texts are resolved, which bounds the
 * reads. The caller sends no more than that; should it ever send more, the
 * texts past the cap answer `null` rather than failing the fetch, so their
 * cards fall back to the per-card BSC lookup like an unmatched card (D2).
 */
export const MAX_CHECKLIST_TEAM_TEXTS = 500;
export const resolveChecklistTeamTexts = internalQuery({
  args: {
    selectorOptionId: v.id("selectorOptions"),
    texts: v.array(v.object({ raw: v.string(), parts: v.array(v.string()) })),
  },
  returns: v.array(v.union(v.array(v.string()), v.null())),
  handler: async (ctx, args) => {
    let scope:
      | { sportId: Id<"selectorOptions"> | undefined; setYear: number | undefined }
      | undefined;
    const out: Array<string[] | null> = [];
    for (const [i, t] of args.texts.entries()) {
      if (i >= MAX_CHECKLIST_TEAM_TEXTS) {
        out.push(null);
        continue;
      }
      const teams = await chooseCandidateTeams(ctx, t.raw, t.parts, async () => {
        if (!scope) {
          scope = {
            sportId: await findSportForSelectorOption(ctx, args.selectorOptionId),
            setYear: await findSetYearForSelectorOption(ctx, args.selectorOptionId),
          };
        }
        return scope;
      });
      out.push(teams ?? null);
    }
    return out;
  },
});

/**
 * The most team texts one place-resolver call reads (each is a handful of
 * indexed reads; the caller batches, `resolveChecklistPlaceTexts`). Texts past
 * it answer null.
 */
export const MAX_PLACE_TEXTS_PER_QUERY = 20;
/** How many `search_name` hits one text reads (the location leg, `findTeamsByLocation`). */
export { PLACE_TEAM_SEARCH_HITS };

/**
 * The rows the sport holds under `x` as a full name (name or alias) plus the
 * rows whose LOCATION is `x`, from one bounded `search_name` read.
 *
 * `saturated` is the guard of rule 8. Both reads are windows
 * (`TEAM_ERA_SCAN_LIMIT` for the name leg, `PLACE_TEAM_SEARCH_HITS` for the
 * search): a window that came back FULL may have cut a second candidate off,
 * and "exactly one" read from it would be a guess. A caller that settles on a
 * count must leave the text alone when `saturated` is set.
 */
async function teamRowsForPlace(
  ctx: QueryCtx | MutationCtx,
  sportId: Id<"selectorOptions">,
  x: string,
): Promise<{ byName: Doc<"teams">[]; byLocation: Doc<"teams">[]; saturated: boolean }> {
  const byName = await findTeamsByFullName(ctx, sportId, x);
  const location = await findTeamsByLocation(ctx, sportId, x);
  const saturated = byName.length >= TEAM_ERA_SCAN_LIMIT || location.saturated;
  const byLocation = location.rows;
  return { byName, byLocation, saturated };
}

/**
 * The set's sport and league(s) a place is read in, or null when it has no
 * sport or no league (no guessing across leagues). Read once per query.
 */
async function placeScope(
  ctx: QueryCtx | MutationCtx,
  selectorOptionId: Id<"selectorOptions">,
): Promise<{ sportId: Id<"selectorOptions">; leagues: ReadonlySet<string> } | null> {
  const sportId = await findSportForSelectorOption(ctx, selectorOptionId);
  if (!sportId) return null;
  const leagues = new Set<string>(await effectiveSetLeagueIds(ctx, selectorOptionId));
  return leagues.size === 0 ? null : { sportId, leagues };
}

/**
 * Every team of the set's league(s), of any era, located at `x`; null when the
 * text is not read as a place (a team answers to it by name or alias, or the
 * read came back full and a further team may be past it: rule 8, a count read
 * from a window is not trusted).
 */
async function inLeagueTeamsAtPlace(
  ctx: QueryCtx | MutationCtx,
  scope: { sportId: Id<"selectorOptions">; leagues: ReadonlySet<string> },
  x: string,
): Promise<Doc<"teams">[] | null> {
  const { byName, byLocation, saturated } = await teamRowsForPlace(ctx, scope.sportId, x);
  if (byName.length > 0 || saturated) return null;
  return byLocation.filter((row) => row.leagueId && scope.leagues.has(row.leagueId));
}

/**
 * The one team these candidates mean, as the string the card carries, or null.
 * `qualifying` is EVERY in-league team at the place, whatever its era, and it
 * must be exactly one (`pickPlaceTeam`): with several, the set year does not
 * choose, the text stays as printed and the Names gate and the commit let the
 * card's players decide (`resolveCardTeamName`'s place leg), else the operator.
 * The commit's own lookup of that string must land on the same row, so the card
 * cannot be written to another team than the one chosen.
 *
 * NEO-602: the commit's lookup is `resolveCardTeamName`, and a full name that
 * reaches two eras ("Oakland Athletics" is one team's name and another's
 * alias) is the cards' players' to settle, which this has no cards to ask. Read
 * year-only with that rule's alias-vs-own-name guard, such a name answers null
 * and the place stays parked for the operator.
 */
async function settleOneTeam(
  ctx: QueryCtx | MutationCtx,
  sportId: Id<"selectorOptions">,
  setYear: number | undefined,
  qualifying: readonly Doc<"teams">[],
  setLeagues: ReadonlySet<string>,
): Promise<string | null> {
  const picked = pickPlaceTeam(qualifying, setYear);
  if (!picked) return null;
  const name = teamFullName(picked);
  const back = await resolveCardTeamName(ctx, sportId, name, setYear, {
    setLeagueIds: async () => setLeagues,
  });
  return back.teamId === picked._id ? name : null;
}

/**
 * NEO-591 (collector review) — a checklist team printed as a PLACE.
 *
 * Onyx prints teams as places ("Seattle", "Arizona", "St Louis"), and none of
 * those is a team's name, so every such card was parked and the operator was
 * asked about each one. When a plain team text names no team by name or alias,
 * this tries the location: the teams whose location IS the text, limited to
 * the set's league(s) (`effectiveSetLeagueIds`), across ALL their eras, and
 * EXACTLY ONE may exist, and the commit's own lookup of its full name must
 * land on that same row (`settleOneTeam`).
 *
 *  - "Seattle" in an MLB set with one in-league Seattle team is the Mariners
 *    (the Kraken and the Seahawks are in other leagues). "New York" in an MLB
 *    set is two teams: unchanged.
 *  - Jason, 2026-11-20: several in-league teams of DIFFERENT ERAS at one place
 *    (the 1969 Seattle Pilots beside the Mariners) are NOT settled by the set
 *    year, which would link a retro Pilots card printed "Seattle" to the
 *    Mariners without a word. The text is left as printed; the Names gate and
 *    the commit decide per card from the players' stints, else the operator
 *    (`resolveCardTeamName`, `placeLeagueIds`). At pairing it stands as the
 *    checklist's printed text; against a marketplace team that is one of the
 *    place's teams it AGREES (`resolveChecklistPlaceTeamIds`), against any
 *    other team it is a disagreement the operator settles.
 *  - A set with no league skips this entirely: no guessing across leagues.
 *  - A text some team already answers to by name or alias is left alone (the
 *    commit resolves it as it always did), as is a text with a comma (the
 *    whole-name-first resolver owns those). "(A)" / "(N)" are not read.
 *  - A read that came back full (`teamRowsForPlace`) is not trusted to count:
 *    the text is left alone, and the card stays parked for the operator.
 *
 * Answers are aligned with `texts`: the settled team's full name, else null
 * (the text is unchanged). At most `MAX_PLACE_TEXTS_PER_QUERY` texts are
 * read per call (about ten indexed reads each; the caller batches,
 * `resolveChecklistPlaceTexts`); texts past it answer null. Internal: only
 * `fetchCardChecklist` and `applyPublishedChecklistPairs` ask, behind their
 * own `requireAdmin`.
 */
export const resolveChecklistPlaceTeams = internalQuery({
  args: {
    selectorOptionId: v.id("selectorOptions"),
    texts: v.array(v.string()),
  },
  returns: v.array(v.union(v.string(), v.null())),
  handler: async (ctx, args) => {
    const scope = await placeScope(ctx, args.selectorOptionId);
    if (!scope) return args.texts.map(() => null);
    const setYear = await findSetYearForSelectorOption(ctx, args.selectorOptionId);
    const out: Array<string | null> = [];
    for (const [i, raw] of args.texts.entries()) {
      const x = i >= MAX_PLACE_TEXTS_PER_QUERY ? null : placeTextOrNull(raw);
      const inLeague = x ? await inLeagueTeamsAtPlace(ctx, scope, x) : null;
      out.push(
        inLeague
          ? await settleOneTeam(ctx, scope.sportId, setYear, inLeague, scope.leagues)
          : null,
      );
    }
    return out;
  },
});

/**
 * NEO-591 (Jason, 2026-11-20) — the teams a printed PLACE could mean, as ids:
 * EVERY team of the set's league(s), whatever its era, whose location is the
 * text. `resolveChecklistPlaceTeams` settles a place only when it is one team;
 * this answers for the places it left as printed ("Seattle": the Pilots and
 * the Mariners), so a card whose marketplace names one of those teams can be
 * recognised as agreeing with the checklist instead of raising a team conflict
 * (`applyChecklistRow`, `resolvePlaceTeamIds`). The place adds no claim beyond
 * the marketplace's team; it never chooses a team and never writes one.
 *
 * Same scope and guards as `resolveChecklistPlaceTeams`, read once and shared
 * (`placeScope`, `inLeagueTeamsAtPlace`): a set with no league, a text some
 * team answers to by name or alias, a text read as no place (blank, a comma,
 * over-long), a read that came back full, and a place no in-league team holds
 * all answer null. Aligned with `texts`; at most `MAX_PLACE_TEXTS_PER_QUERY`
 * texts are read per call (the caller batches). Internal: only the admin-gated
 * pairing actions ask.
 */
export const resolveChecklistPlaceTeamIds = internalQuery({
  args: {
    selectorOptionId: v.id("selectorOptions"),
    texts: v.array(v.string()),
  },
  returns: v.array(v.union(v.array(v.id("teams")), v.null())),
  handler: async (ctx, args) => {
    const scope = await placeScope(ctx, args.selectorOptionId);
    if (!scope) return args.texts.map(() => null);
    const out: Array<Array<Id<"teams">> | null> = [];
    for (const [i, raw] of args.texts.entries()) {
      const x = i >= MAX_PLACE_TEXTS_PER_QUERY ? null : placeTextOrNull(raw);
      const inLeague = x ? await inLeagueTeamsAtPlace(ctx, scope, x) : null;
      out.push(inLeague && inLeague.length > 0 ? inLeague.map((row) => row._id) : null);
    }
    return out;
  },
});

/**
 * NEO-591 — the most team names `resolveTeamIdentities` resolves in one call.
 * Each is one indexed alias/name read; a name past the cap answers null (the
 * operator picks, nothing is guessed).
 */
export const MAX_TEAM_IDENTITY_TEXTS = 200;

/**
 * NEO-591 — which NB team each name means, or null. For the checklist-versus-
 * marketplace team comparison: "Oakland Athletics" (BSC) and "Oakland A's"
 * (the checklist) are two aliases of one NB team, so they agree and the
 * operator is never asked. Goes through `resolveCardTeamName`, the card rule
 * the gate and the commit prelude use (a SET year, a card can show a team's
 * past), read year-only: the cards' players are not resolved yet at pairing
 * time. NEO-602: a name that reaches two eras the year cannot separate, or
 * that the year reaches only as an alias while another team holds it as its
 * own name ("Oakland Athletics" in a 2025 set), answers null; so does a name
 * that matches no team. The disagreement then stays the operator's (rules 7
 * and 8), never settled by the year against the players.
 *
 * Internal: the actions that ask are admin-gated themselves.
 */
export const resolveTeamIdentities = internalQuery({
  args: {
    selectorOptionId: v.id("selectorOptions"),
    names: v.array(v.string()),
  },
  returns: v.array(v.union(v.id("teams"), v.null())),
  handler: async (ctx, args) => {
    const none = args.names.map(() => null);
    const sportId = await findSportForSelectorOption(ctx, args.selectorOptionId);
    if (!sportId) return none;
    const setYear = await findSetYearForSelectorOption(ctx, args.selectorOptionId);
    const setLeagueIds = setLeagueLoader(ctx, args.selectorOptionId);
    const out: Array<Id<"teams"> | null> = [];
    for (const [i, raw] of args.names.entries()) {
      const name = raw.trim();
      if (i >= MAX_TEAM_IDENTITY_TEXTS || !name || name.length > MAX_PLAYER_NAME_LENGTH) {
        out.push(null);
        continue;
      }
      const { teamId } = await resolveCardTeamName(ctx, sportId, name, setYear, {
        setLeagueIds,
      });
      out.push(teamId ?? null);
    }
    return out;
  },
});

/**
 * The modal's live view, scoped to the signed-in operator.
 *
 * Scoping matters as much here as it does in `startCandidateBatch`: this query
 * is what the modal subscribes to, so an unscoped read let one operator's
 * fetch repopulate — or empty — another operator's open dialog. A caller with
 * no identity sees nothing rather than erroring; the query is reactive and the
 * modal mounts before auth necessarily resolves, so an empty batch is the
 * honest answer and a throw would only surface as a broken subscription.
 *
 * Returns EVERY candidate in the operator's batch, pending teams included — pairing does
 * not need a team. `ready` counts the rows whose team lookup is settled, so the
 * UI can show enrichment progress — and it is what the client gates Confirm and
 * the one-marketplace auto-keep on: `batchId` equal to the fetch's
 * `candidateBatchId`, `ready` at or past its `readyAfterTeams` (NEO-333), and
 * `ready === total` with `total` equal to its `candidateCount` (NEO-341). A row
 * is `pending` only while a lookup it is owed is outstanding, so together these
 * say every lookup the fetch owed has been written AND has reached this
 * subscriber. The action's promise cannot say the second half.
 *
 * ## NEO-203 — admin-gated, but still non-throwing
 *
 * Every other function in the checklist pipeline is `requireAdmin`; this one
 * was only ever auth-SCOPED, which was a gap rather than a decision — the
 * cards it hands back are a privileged marketplace fetch, and set building is
 * an admin surface end to end.
 *
 * It checks the role WITHOUT throwing, because the not-yet-authenticated case
 * is real and normal here: this query is reactive and the modal mounts before
 * auth necessarily resolves, so a throw surfaces as a broken subscription
 * rather than as a permission error. An empty batch is the honest answer for
 * "nobody who may see this is asking" — and a non-admin cannot write candidate
 * rows in the first place (`startCandidateBatch` runs behind
 * `fetchCardChecklist`'s own `requireAdmin`), so the scope and the gate agree.
 */
export const getReadyCandidates = query({
  args: { selectorOptionId: v.id("selectorOptions") },
  // Deliberately public-by-shape but self-scoping AND admin-gated: the handler
  // reads the caller's identity and role, and can only ever return rows an
  // admin caller wrote themselves.
  returns: v.object({
    batchId: v.optional(v.string()),
    total: v.number(),
    ready: v.number(),
    cards: v.array(
      v.object({
        _id: v.id("checklistCandidates"),
        cardNumber: v.string(),
        cardName: v.string(),
        teams: v.optional(v.array(v.string())),
        players: v.optional(v.array(v.string())),
        attributes: v.optional(v.array(v.string())),
        isRookie: v.optional(v.boolean()),
        isRelic: v.optional(v.boolean()),
        // NEO-591 — see the schema note.
        isProspect: v.optional(v.boolean()),
        isManager: v.optional(v.boolean()),
        // NEO-743 — the table's `chips`, named as the card-level claim the
        // client carries (`claimedChips`).
        claimedChips: v.optional(v.array(v.string())),
        teamCell: v.optional(v.string()),
        printRun: v.optional(v.number()),
        unnumberedPrintRun: v.optional(v.number()),
        autographType: v.optional(v.string()),
        cardVariation: v.optional(v.string()),
        cardError: v.optional(v.string()),
        isVariation: v.optional(v.boolean()),
        platformData: cardPlatformWireDataValidator,
        nameConflict: v.optional(
          v.object({ bsc: v.string(), sportlots: v.string() }),
        ),
        playersConflict: v.optional(playersConflictValidator),
        // PR 451 (NEO-478) — see the schema note; the wizard's "Checklist
        // says otherwise" step reads it.
        checklistConflict: v.optional(checklistConflictValidator),
        bucket: bucketValidator,
        // NEO-496 — how the card paired with the publisher checklist.
        checklistLink: v.optional(checklistLinkValidator),
        // NEO-591 — see `sourceNumbersValidator`.
        sourceNumbers: v.optional(sourceNumbersValidator),
        // NEO-591 (variations) — see the schema field.
        preKept: v.optional(v.literal(true)),
        numberMinted: v.optional(v.literal(true)),
        variationGroup: v.optional(v.string()),
        // NEO-779 — see the schema note.
        nbCardId: v.optional(v.id("cardChecklist")),
        confidence: v.optional(v.number()),
        // NEO-640 — see the schema note.
        pairedBy: v.optional(marketplacePairViaValidator),
        stem: v.string(),
        teamResolved: v.boolean(),
        // NEO-335 — see the schema note. Carried onto the preview card by
        // `candidateToPairingCard`, so the commit can tell an answered blank
        // from a failed lookup.
        teamLookup: v.optional(teamLookupValidator),
        // NEO-335 — BSC's unsplit team value where `teams` does not say it
        // (see the schema note). Meant to ride back on the preview card as
        // `rawTeamName`, the commit's "Listed as:" hint.
        rawTeamName: v.optional(v.string()),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    const identity = await getCurrentUserIdentity(ctx);
    if (!identity || !isAdminRole(identity.role)) {
      return { batchId: undefined, total: 0, ready: 0, cards: [] };
    }
    const userId = identity.userId;
    const rows = await ctx.db
      .query("checklistCandidates")
      .withIndex("by_selector_option_and_user", (q) =>
        q
          .eq("selectorOptionId", args.selectorOptionId)
          .eq("createdByUserId", userId),
      )
      .collect();
    if (rows.length === 0) {
      return { batchId: undefined, total: 0, ready: 0, cards: [] };
    }

    const cards = rows
      .map((r) => ({
        _id: r._id,
        cardNumber: r.cardNumber,
        cardName: r.cardName,
        teams: r.teams,
        players: r.players,
        attributes: r.attributes,
        isRookie: r.isRookie,
        isRelic: r.isRelic,
        isProspect: r.isProspect,
        isManager: r.isManager,
        claimedChips: r.chips,
        teamCell: r.teamCell,
        printRun: r.printRun,
        unnumberedPrintRun: r.unnumberedPrintRun,
        autographType: r.autographType,
        cardVariation: r.cardVariation,
        cardError: r.cardError,
        isVariation: r.isVariation,
        platformData: r.platformData,
        // NEO-199: the wrong-player guard fires on the STREAMED view too. The
        // modal opens on this query seconds into a fetch and lives on it for
        // the ~70s of team enrichment that follows, so a conflict withheld here
        // is a conflict the operator reviews the row without.
        nameConflict: r.nameConflict,
        // NEO-251: same reasoning one field over — a roster disagreement
        // withheld from the streamed view is one the operator reviews the row
        // without.
        playersConflict: r.playersConflict,
        checklistConflict: r.checklistConflict,
        bucket: r.bucket,
        checklistLink: r.checklistLink,
        sourceNumbers: r.sourceNumbers,
        preKept: r.preKept,
        numberMinted: r.numberMinted,
        variationGroup: r.variationGroup,
        nbCardId: r.nbCardId,
        confidence: r.confidence,
        pairedBy: r.pairedBy,
        stem: r.stem,
        // Lets the row show "resolving team…" rather than an empty cell that
        // looks like "this card has no team".
        teamResolved: r.status === "ready",
        teamLookup: r.teamLookup,
        rawTeamName: r.rawTeamName,
      }));

    return {
      batchId: rows[0].batchId,
      total: rows.length,
      ready: rows.filter((r) => r.status === "ready").length,
      cards,
    };
  },
});

/**
 * NEO-195 — reap candidates from a fetch that never finished.
 *
 * The normal exits both clean up: confirm promotes then discards, cancel
 * discards. What neither covers is a fetch that DIED — the browser closed
 * mid-sync, the action threw somewhere unhandled, the tab was killed. Those
 * rows have no owner and no one to delete them.
 *
 * Left alone they are not merely litter: `getReadyCandidates` reads by
 * selectorOption AND operator, so a half-finished run of that operator's own
 * would surface stale cards next to a fresh one, and its still-pending stems
 * would withhold groups that have nothing to do with the current fetch.
 *
 * This sweep stays GLOBAL on purpose — it is an hourly cron with no caller to
 * scope to, and abandoned rows belong to operators who are, by definition, not
 * coming back. It is the one function in this file that should not be
 * user-scoped.
 *
 * `startCandidateBatch` already clears the row it is about to write, so this is
 * the backstop for rows nobody comes back to. An hour is far longer than any
 * real fetch (~80s at the worst measured) while staying well short of a
 * session an operator might resume.
 */
const CANDIDATE_STALE_MS = 60 * 60 * 1000;

export const sweepStaleCandidates = internalMutation({
  args: {},
  returns: v.object({ deleted: v.number(), hasMore: v.boolean() }),
  handler: async (ctx) => {
    const cutoff = Date.now() - CANDIDATE_STALE_MS;
    /*
     * NEO-294 — the SCAN was bounded; the DELETES were not.
     *
     * `take(2000)` costs one system operation however many rows it returns, so
     * the bound that mattered was never here — it was the delete per row
     * behind it. Two abandoned ~900-card fetches is ~1,800 operations in one
     * transaction, which `CARDS_PER_COMMIT_CHUNK` measured as straining, and a
     * sweep that throws leaves the litter it exists to clear exactly where it
     * was. So the deletes are bounded too, at the same page every other write
     * in this file uses.
     *
     * The scan stays wider than the page on purpose: the rows this sweep
     * leaves alone are the LIVE ones, and reading past them is what lets one
     * invocation reach stale rows sitting behind a busy operator's batch.
     * Restarting from the top next run converges, because the rows it deletes
     * leave the table.
     */
    /*
     * NEO-681 — a batch a parked Set Up job names is the job's own staged
     * fetch (Match Cards opens from it), so it is never stale however old.
     * The walk goes batch by batch on `by_batch`: the first row past the last
     * batch seen names the next batch, one `by_candidate_batch` read says
     * whether a parked job holds it, and a held batch is jumped whole with
     * `gt("batchId", id)` instead of being read. The scan bound stays 2000
     * rows, so a parked ~900-card batch can neither crowd the stale rows out
     * of the scan nor cost a row read.
     */
    let deleted = 0;
    let hasMore = false;
    let scanned = 0;
    let lastBatch: string | null = null;
    while (scanned < 2000 && !hasMore) {
      const after: string | null = lastBatch;
      const head: Doc<"checklistCandidates"> | null = await ctx.db
        .query("checklistCandidates")
        .withIndex("by_batch", (q) => (after === null ? q : q.gt("batchId", after)))
        .first();
      if (!head) break;
      const batchId: string = head.batchId;
      lastBatch = batchId;
      const parked = await ctx.db
        .query("setUpJobs")
        .withIndex("by_candidate_batch", (q) => q.eq("candidateBatchId", batchId))
        .first();
      if (parked) {
        // A jumped batch costs two reads, so it spends the scan budget too: a
        // run of parked batches cannot keep one invocation looping.
        scanned++;
        continue;
      }
      const rows = await ctx.db
        .query("checklistCandidates")
        .withIndex("by_batch", (q) => q.eq("batchId", batchId))
        .take(2000 - scanned);
      scanned += rows.length;
      for (const row of rows) {
        if (row.lastUpdated >= cutoff) continue;
        if (deleted >= CHECKLIST_CANDIDATE_PAGE) {
          hasMore = true;
          break;
        }
        await ctx.db.delete(row._id);
        deleted++;
      }
    }
    return { deleted, hasMore };
  },
});

/**
 * Drop the CALLER's batch. Called on cancel, and after a confirm has promoted
 * the rows.
 *
 * Candidates are worthless once the operator has decided — keeping them would
 * make the next fetch's "clear stale rows" step do the work instead, one sync
 * later and less obviously.
 *
 * Scoped to the caller for the same reason `startCandidateBatch` is: cancelling
 * your own review must not delete a second operator's live candidates out from
 * under their open modal. `requireAdmin` hands back the caller's id, so the
 * scope costs no second identity lookup.
 *
 * ## NEO-294 — bounded, and what Cancel still guarantees
 *
 * This was a `.collect()` plus a delete per row: on the ~900-card set the seed
 * job syncs, ~901 system operations sitting behind a Cancel button, with
 * nothing but the set's size deciding whether it fit. It now deletes one
 * `CHECKLIST_CANDIDATE_PAGE` and hands the tail to `clearCandidatesTail`, so a
 * ~900-card discard is one transaction of 700 and one of ~200 rather than one
 * of 901, and a set twice that size costs a third rather than failing.
 *
 * `deleted` is what THIS call deleted, and `hasMore` says a continuation is
 * carrying the rest — the same honest per-call reporting the entity-review
 * bulk walk uses. The callers in `CardChecklist` await this before they say
 * anything to the operator, so nothing announces a discard that has not begun;
 * a set large enough to page finishes emptying a few milliseconds later, and
 * in every flow the modal is being torn down anyway.
 */
export const discardCandidates = mutation({
  args: { selectorOptionId: v.id("selectorOptions") },
  returns: v.object({
    deleted: v.number(),
    // NEO-294 — true when a scheduled continuation is carrying the rest.
    hasMore: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    const { cleared, hasMore } = await clearCandidatePage(
      ctx,
      args.selectorOptionId,
      userId,
    );
    // NEO-402 — the fetch's name answers belong to the same session and end
    // with it: confirm and cancel both arrive here.
    await clearRecord(ctx, args.selectorOptionId, userId);
    if (hasMore) {
      await ctx.scheduler.runAfter(
        0,
        internal.checklistCandidates.clearCandidatesTail,
        { selectorOptionId: args.selectorOptionId, userId },
      );
    }
    return { deleted: cleared, hasMore };
  },
});

/**
 * NEO-779 (S1, P-A) — does the set this row sits under have a Set Up run that
 * is latched `linking`? The server's own answer, read from `setUpRuns`: a flag
 * the client sends (`fromNbCards`, `linkExisting`) is honoured only where this
 * is true, so a build's retry or a stale tab never reads or links a set's cards.
 */
async function setRunIsLinking(
  ctx: QueryCtx,
  selectorOptionId: Id<"selectorOptions">,
): Promise<boolean> {
  const setId = await findSetForSelectorOption(ctx, selectorOptionId);
  if (!setId) return false;
  const run = await ctx.db
    .query("setUpRuns")
    .withIndex("by_set", (q) => q.eq("setId", setId))
    .first();
  return run?.linking === true;
}

/** NEO-779 (S1) — `setRunIsLinking` for an action to ask (the parallel build). */
export const setRunIsLinkingForRow = internalQuery({
  args: { selectorOptionId: v.id("selectorOptions") },
  returns: v.boolean(),
  handler: async (ctx, args) => await setRunIsLinking(ctx, args.selectorOptionId),
});

/**
 * NEO-779 — link mode: the leaf's OWN cards as the checklist rows a fetch
 * pairs the marketplaces' cards against (`fetchCardChecklist` with
 * `fromNbCards`). One entry per card: its id, its number and name as stored,
 * and the row it stands for (`nbCardChecklistRow`, which reads only the card's
 * own fields).
 *
 * `none` when the leaf holds no card, or when its set's run is not latched
 * `linking` (the fetch then reads its stored checklist, as a build does). `tooBig` past `LEAF_READ_MAX_ROWS`, the same
 * ceiling a stored checklist is read under: the caller refuses the run rather
 * than pair against a part of the leaf, because a card left out would be added
 * a second time.
 */
export const nbCardRowsForLeaf = internalQuery({
  args: { selectorOptionId: v.id("selectorOptions") },
  returns: v.union(
    v.object({ kind: v.literal("none") }),
    v.object({ kind: v.literal("tooBig"), rowCount: v.number() }),
    v.object({
      kind: v.literal("cards"),
      cards: v.array(
        v.object({
          id: v.id("cardChecklist"),
          cardNumber: v.string(),
          cardName: v.string(),
          /** The marketplace refs the card already holds, for the fetch's ref tier. */
          bscRef: v.optional(v.string()),
          slRef: v.optional(v.string()),
          row: publishedChecklistStoredRowValidator,
        }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    if (!(await setRunIsLinking(ctx, args.selectorOptionId))) return { kind: "none" as const };
    const rows = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", args.selectorOptionId))
      .take(LEAF_READ_MAX_ROWS + 1);
    if (rows.length === 0) return { kind: "none" as const };
    if (rows.length > LEAF_READ_MAX_ROWS) {
      return { kind: "tooBig" as const, rowCount: rows.length };
    }
    const teamNameById = new Map<Id<"teams">, string>();
    for (const card of rows) {
      for (const teamId of card.teamOnCardIds ?? []) {
        if (teamNameById.has(teamId)) continue;
        const team = await ctx.db.get(teamId);
        if (team) teamNameById.set(teamId, teamFullName(team));
      }
    }
    return {
      kind: "cards" as const,
      cards: rows.map((card) => ({
        id: card._id,
        cardNumber: card.cardNumber,
        cardName: card.cardName,
        ...(card.platformData?.bsc?.ref ? { bscRef: card.platformData.bsc.ref } : {}),
        ...(card.platformData?.sportlots?.ref ? { slRef: card.platformData.sportlots.ref } : {}),
        row: nbCardChecklistRow(
          card,
          (card.teamOnCardIds ?? []).flatMap((id) => {
            const name = teamNameById.get(id);
            return name ? [name] : [];
          }),
        ),
      })),
    };
  },
});

/**
 * NEO-779 — link mode's commit guard: which of these card ids are rows of this
 * leaf. A card id the client sent is a hint; the commit keeps only the ones
 * this answers with (a row of another leaf, or one that is gone, is not in it),
 * each with the marketplace refs it already holds.
 */
export const leafRowIdsAmong = internalQuery({
  args: {
    selectorOptionId: v.id("selectorOptions"),
    ids: v.array(v.id("cardChecklist")),
  },
  returns: v.array(
    v.object({
      id: v.id("cardChecklist"),
      /** The refs the row already holds (NEO-779 S2): the commit never replaces one. */
      bscRef: v.optional(v.string()),
      slRef: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    const out: Array<{ id: Id<"cardChecklist">; bscRef?: string; slRef?: string }> = [];
    for (const id of new Set(args.ids)) {
      const row = await ctx.db.get(id);
      if (row && row.selectorOptionId === args.selectorOptionId) {
        out.push({
          id,
          ...(row.platformData?.bsc?.ref ? { bscRef: row.platformData.bsc.ref } : {}),
          ...(row.platformData?.sportlots?.ref ? { slRef: row.platformData.sportlots.ref } : {}),
        });
      }
    }
    return out;
  },
});
