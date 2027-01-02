/**
 * NEO-906 (1c) — everything a set still needs, in one call.
 *
 * `setWorklist` lists the questions a set's cards still ask a person, pink (fix)
 * and blue (check), across all its groups, grouped by what is asked (one printed
 * name on 40 cards is one question), with the evidence and the answers each
 * question accepts. It is what an LLM reads to build a set with no screens.
 *
 * READ ONLY. Nothing is written and nothing is stored (CLAUDE.md invariant 9):
 * every number here is read from the cards as they stand. The attention is the
 * per-card rule Tidy Up uses (`deriveCardAttention` with the live reads of
 * `cardAttentionLive`), so a leaf's `fix` + `check` is `leafAttention`'s for the
 * same leaf, except a leaf with guest cards: a guest counts in its home leaf here,
 * where `leafAttention` cross-lists it into the leaf it visits; the grouping is
 * `lib/tidyQuestions.ts` (pure); the evidence is what the Tidy Up tiles read (`nameLookupAnswer`, `teamSuggestionsImpl` through
 * `teamPrefillInputs` and `buildTeamLine`). A marketplace's team name is shown
 * as a choice and never written or preselected (invariant 8).
 *
 * Differences from the browser, by design:
 *  - a guest card (cross-listed into another leaf) counts in its HOME leaf,
 *    where it is printed, not in the leaf it visits;
 *  - a card still waiting on the automatic team lookup asks nothing yet (D8): it
 *    is counted (`awaitingTeamLookup`, and the names on it as
 *    `namesAwaitingLookup`, NEO-1147), not asked. `includeWaiting` lists those
 *    name questions, marked `awaiting`;
 *  - a call is one page (NEO-1086). It takes leaves until a time budget,
 *    `WORKLIST_PAGE_CARDS_MAX` cards or `WORKLIST_QUESTIONS_MAX` questions are
 *    spent, and lists questions up to `questionsMax` and about
 *    `WORKLIST_PAGE_BYTES_MAX` bytes, then hands back `continueCursor`.
 *    `questionsMax` and the byte bound cut the listing only, never which leaves
 *    are read and counted. Every page takes a leaf or lists a question. Questions are grouped across the leaves of ONE page, so a name
 *    printed in leaves of two pages arrives as two questions with the same
 *    `key`: callers merge by `key`;
 *  - every count is of the leaves this page covers (`leaves`,
 *    `counts.leaves` of `counts.leavesTotal`), over all their cards, whatever
 *    `mustFix` or `countsOnly` say; only `counts.questions` and
 *    `counts.questionsMore` follow `mustFix`. A page that carries on inside the
 *    same leaves (their questions did not fit) reports those leaves again.
 *
 * Caps refuse or page, never truncate silently: a set over
 * `WORKLIST_LEAVES_MAX` leaves is refused; a page past its question or byte
 * bound says how many more of its leaves' questions are still to come
 * (`counts.questionsMore`); a question lists `QUESTION_CARDS_MAX` cards and
 * says `cardsMore`.
 *
 *   - `setWorklist`   public, admin action.
 *   - `setWorklistAs` internal: the same for a user the server names (the MCP).
 */
import { ConvexError, v } from "convex/values";
import {
  action,
  internalAction,
  internalQuery,
  type ActionCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { findSportForSelectorOption } from "./cardChecklist";
import { teamSuggestionsImpl } from "./cardChecklist";
import { erasByNameAndSportImpl } from "./teams";
import { nameLookupAnswer } from "./tidyLookups";
import type { Enrichment } from "./tidyNames";
import { tidyLeafFactsImpl } from "./selectorOptions";
import { CARD_LOAD_PAGE, CARD_LOAD_PAGE_BYTES, resolveBuildSource } from "./parallelChecklistBuild";
import { displayStatus, sourceClaimHold, type ParallelClaimHold } from "./setUp";
import {
  deriveCardAttention,
  isAwaitingTeamLookup,
  parallelBuildHold,
  titleDropsOf,
  type LiveCareerGap,
  type TidyAttentionItem,
} from "./features/cardAttention";
import { leafDefaultPrintRun, liveAttentionFor } from "./features/cardAttentionLive";
import { loadTagMap } from "./lib/attributeTagStore";
import { teamChoiceLabels } from "./lib/teamRow";
import { careerGapPairs, careerGapsByCardFrom, type CareerGapPair } from "./lib/careerGapPairs";
import { COVERAGE_PAIRS_PER_INTERNAL_READ } from "./careerCoverage";
import { findSetYearForSelectorOption } from "./lib/selectorAncestry";
import { teamDefaultOf } from "./lib/selectorTeams";
import { buildTeamLine, teamPrefillInputs, type PlayerEvidence, type TeamHold } from "./lib/teamPrefill";
import { nameKeyOf, defaultSportFrom, takeFactsInto, withHoldFactsFrom } from "./lib/tidyOpenPass";
import { clampBudgetMs } from "./lib/budgetMs";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import {
  WORKLIST_QUESTIONS_MAX,
  answersFor,
  compareQuestionCards,
  decodeQuestionCursor,
  encodeQuestionCursor,
  groupQuestions,
  namesAwaitingLookupKeys,
  pageLength,
  positionAfter,
  questionsAfter,
  type Question,
  type WorklistCard,
} from "./lib/tidyQuestions";
import type { GateItem } from "./lib/tidyAnswerDecisions";
import { AUTOGRAPH_FORMATS } from "./features/deriveCardFeatures";
import { teamFullName } from "../lib/teams/team-name";

/** A call refuses a set with more card-bearing leaves than this. */
export const WORKLIST_LEAVES_MAX = 1000;
/** A leaf with more cards than this is refused, never cut short. */
export const WORKLIST_LEAF_CARDS_MAX = 20_000;
/** A `setWorklist` call stops starting leaves after this long and hands back a cursor. */
export const WORKLIST_BUDGET_MS = 4 * 60 * 1000;
/** Most leaves scanned at the same time; fewer when their card counts are large. */
export const WORKLIST_LEAF_CONCURRENCY = 8;
/** NEO-1086 — a page stops taking leaves at about this many cards (it always takes one). */
export const WORKLIST_PAGE_CARDS_MAX = 6000;
/** NEO-1086 — about the most a page's leaves and questions weigh as JSON (it always lists one question). */
export const WORKLIST_PAGE_BYTES_MAX = 2 * 1024 * 1024;
/** Names one evidence read answers (`tidyLookups.enqueue`'s cost note: ~28 calls each at worst). */
export const WORKLIST_NAME_EVIDENCE_PAGE = 50;
/** Team lines one evidence read answers (each reads its players' stored cards and careers). */
export const WORKLIST_TEAM_EVIDENCE_PAGE = 10;
/** The same-name players one name question lists (NEO-873); a full list says it may be cut (`candidatesCapped`). */
export const WORKLIST_CANDIDATES_MAX = 32;
/** Cards one gap read re-reads. */
const GAP_CARDS_PER_READ = 50;

// ─── shapes ────────────────────────────────────────────────────────────────

const levelValidator = v.union(v.literal("fix"), v.literal("check"));

/** One flagged card of a leaf, as the page reads it. */
const flaggedCardValidator = v.object({
  cardId: v.id("cardChecklist"),
  cardNumber: v.string(),
  createdAt: v.number(),
  cardName: v.string(),
  level: levelValidator,
  items: v.array(v.any()),
  playerIds: v.array(v.string()),
  /** Names still waiting on the card: `isTeamlessOnLine` reads them (the line's "Apply to all"). */
  pendingPlayerNames: v.optional(v.array(v.string())),
  teamIds: v.array(v.string()),
  bscTeamName: v.optional(v.string()),
  teamCheckOutcome: v.optional(v.string()),
  awaitingTeamLookup: v.boolean(),
  /** `parallelBuildHold(row) !== null`. */
  holds: v.boolean(),
  listingTitle: v.optional(v.string()),
  stickerCaption: v.optional(v.string()),
  cardVariation: v.optional(v.string()),
  sourceDisagreements: v.optional(v.any()),
});
type FlaggedCard = {
  cardId: Id<"cardChecklist">;
  cardNumber: string;
  createdAt: number;
  cardName: string;
  level: "fix" | "check";
  items: TidyAttentionItem[];
  playerIds: string[];
  pendingPlayerNames?: string[];
  teamIds: string[];
  bscTeamName?: string;
  teamCheckOutcome?: string;
  awaitingTeamLookup: boolean;
  holds: boolean;
  listingTitle?: string;
  stickerCaption?: string;
  cardVariation?: string;
  sourceDisagreements?: WorklistCard["sourceDisagreements"];
};

/** What the career rule and the batch tier read of every card with a player and a team. */
const liteCardValidator = v.object({
  cardId: v.id("cardChecklist"),
  playerIds: v.array(v.id("players")),
  teamIds: v.array(v.id("teams")),
  attributes: v.optional(v.array(v.string())),
});
type LiteCard = {
  cardId: Id<"cardChecklist">;
  playerIds: Id<"players">[];
  teamIds: Id<"teams">[];
  attributes?: string[];
};

const leafInfoValidator = v.object({
  sportId: v.union(v.id("selectorOptions"), v.null()),
  setYear: v.union(v.number(), v.null()),
  /** The leaf's own team default is "No Team" (`TeamFillChips`' `setNoTeam`). */
  noTeam: v.boolean(),
});
type LeafInfo = { sportId: Id<"selectorOptions"> | null; setYear: number | null; noTeam: boolean };

const pageValidator = v.object({
  info: v.optional(leafInfoValidator),
  cards: v.array(flaggedCardValidator),
  lite: v.array(liteCardValidator),
  total: v.number(),
  fix: v.number(),
  check: v.number(),
  awaiting: v.number(),
  isDone: v.boolean(),
  continueCursor: v.string(),
});
type LeafPage = {
  info?: LeafInfo;
  cards: FlaggedCard[];
  lite: LiteCard[];
  total: number;
  fix: number;
  check: number;
  awaiting: number;
  isDone: boolean;
  continueCursor: string;
};

/** One card projected for the worklist: the rule's answer plus the fields the grouping reads. */
function flaggedOf(
  card: Doc<"cardChecklist">,
  attention: ReturnType<typeof deriveCardAttention>,
): FlaggedCard {
  return {
    cardId: card._id,
    cardNumber: card.cardNumber,
    createdAt: card._creationTime,
    cardName: card.cardName,
    level: attention.level as "fix" | "check",
    items: attention.items,
    playerIds: [...(card.playerIds ?? [])],
    ...(card.pendingPlayerNames && card.pendingPlayerNames.length > 0
      ? { pendingPlayerNames: [...card.pendingPlayerNames] }
      : {}),
    teamIds: [...(card.teamOnCardIds ?? [])],
    ...(card.bscTeamName !== undefined ? { bscTeamName: card.bscTeamName } : {}),
    ...(card.teamCheckOutcome !== undefined ? { teamCheckOutcome: card.teamCheckOutcome } : {}),
    awaitingTeamLookup: isAwaitingTeamLookup(card),
    holds: parallelBuildHold(card) !== null,
    listingTitle: card.listingTitle,
    ...(card.stickerCaption !== undefined ? { stickerCaption: card.stickerCaption } : {}),
    ...(card.cardVariation !== undefined ? { cardVariation: card.cardVariation } : {}),
    ...(card.sourceDisagreements && card.sourceDisagreements.length > 0
      ? { sourceDisagreements: card.sourceDisagreements as WorklistCard["sourceDisagreements"] }
      : {}),
  };
}

// ─── internal reads ────────────────────────────────────────────────────────

/**
 * One page of a leaf's OWN cards (CARD_LOAD_PAGE rows / 4 MiB, the bounds the
 * checklist loaders page by): the cards with anything for a person, the compact
 * rows the career rule and the team batch read, and the counts over every card
 * of the page. The first page also answers the leaf's own facts. Internal.
 */
export const worklistLeafPage = internalQuery({
  args: {
    leafId: v.id("selectorOptions"),
    cursor: v.union(v.string(), v.null()),
  },
  returns: pageValidator,
  handler: async (ctx, args): Promise<LeafPage> => {
    const leaf = await ctx.db.get(args.leafId);
    if (!leaf) throw new ConvexError("That checklist is gone.");
    const printRun = leafDefaultPrintRun(leaf.features);
    const drops = titleDropsOf(leaf.metadata);
    const knownTags = await loadTagMap(ctx);
    const page = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", args.leafId))
      .paginate({
        numItems: CARD_LOAD_PAGE,
        cursor: args.cursor,
        maximumBytesRead: CARD_LOAD_PAGE_BYTES,
      });

    const out: LeafPage = {
      cards: [],
      lite: [],
      total: page.page.length,
      fix: 0,
      check: 0,
      awaiting: 0,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
    for (const card of page.page) {
      const attention = deriveCardAttention(
        card,
        liveAttentionFor(card, args.leafId, undefined, printRun, drops, knownTags),
      );
      if (isAwaitingTeamLookup(card)) out.awaiting += 1;
      if (attention.level === "fix") out.fix += 1;
      else if (attention.level === "check") out.check += 1;
      if (attention.level !== "none") out.cards.push(flaggedOf(card, attention));
      if ((card.playerIds?.length ?? 0) > 0 && (card.teamOnCardIds?.length ?? 0) > 0) {
        out.lite.push({
          cardId: card._id,
          playerIds: [...(card.playerIds ?? [])],
          teamIds: [...(card.teamOnCardIds ?? [])],
          ...(card.attributes ? { attributes: [...card.attributes] } : {}),
        });
      }
    }
    if (args.cursor === null) {
      out.info = {
        sportId: (await findSportForSelectorOption(ctx, args.leafId)) ?? null,
        setYear: (await findSetYearForSelectorOption(ctx, args.leafId)) ?? null,
        noTeam: teamDefaultOf(leaf).kind === "noTeam",
      };
    }
    return out;
  },
});

/**
 * The cards with a career gap, read again with the gap in hand: the rule's whole
 * answer for each (the page could not know the gap). Only the leaf's own cards.
 * Internal.
 */
export const worklistGapCards = internalQuery({
  args: {
    leafId: v.id("selectorOptions"),
    gaps: v.array(
      v.object({ cardId: v.id("cardChecklist"), playerId: v.string(), teamId: v.string() }),
    ),
  },
  returns: v.array(flaggedCardValidator),
  handler: async (ctx, args): Promise<FlaggedCard[]> => {
    const leaf = await ctx.db.get(args.leafId);
    if (!leaf) throw new ConvexError("That checklist is gone.");
    const printRun = leafDefaultPrintRun(leaf.features);
    const drops = titleDropsOf(leaf.metadata);
    const knownTags = await loadTagMap(ctx);
    const byCard = new Map<string, LiveCareerGap[]>();
    for (const gap of args.gaps) {
      const list = byCard.get(gap.cardId) ?? [];
      list.push({ playerId: gap.playerId, teamId: gap.teamId });
      byCard.set(gap.cardId, list);
    }
    const out: FlaggedCard[] = [];
    for (const [cardId, gaps] of byCard) {
      const card = await ctx.db.get(cardId as Id<"cardChecklist">);
      if (!card || card.selectorOptionId !== args.leafId) continue;
      const attention = deriveCardAttention(
        card,
        liveAttentionFor(card, args.leafId, gaps, printRun, drops, knownTags),
      );
      if (attention.level !== "none") out.push(flaggedOf(card, attention));
    }
    return out;
  },
});

/** Each leaf's stored card count (NEO-358's), null where it was never counted. Internal. */
export const worklistLeafCounts = internalQuery({
  args: { leafIds: v.array(v.id("selectorOptions")) },
  returns: v.array(v.union(v.number(), v.null())),
  handler: async (ctx, args): Promise<Array<number | null>> => {
    const out: Array<number | null> = [];
    for (const leafId of args.leafIds) out.push((await ctx.db.get(leafId))?.cardCount ?? null);
    return out;
  },
});

/** Labels: the set's, and each leaf's path under it. Internal. */
export const worklistLabels = internalQuery({
  args: { setId: v.id("selectorOptions"), leafIds: v.array(v.id("selectorOptions")) },
  returns: v.object({
    set: v.string(),
    sportId: v.union(v.id("selectorOptions"), v.null()),
    leaves: v.array(v.object({ leafId: v.id("selectorOptions"), label: v.string() })),
  }),
  handler: async (ctx, args) => {
    const set = await ctx.db.get(args.setId);
    if (!set) throw new ConvexError("That set is gone.");
    const byLevel = new Map<string, string>();
    for (let at: Doc<"selectorOptions"> | null = set, hops = 0; at && hops < 16; hops += 1) {
      byLevel.set(at.level, at.value);
      at = at.parentId ? await ctx.db.get(at.parentId) : null;
    }
    const setLabel = ["year", "manufacturer", "setName"]
      .map((level) => byLevel.get(level))
      .filter((value): value is string => !!value)
      .join(" ");
    const labels = new Map<string, string>();
    const labelOf = async (id: Id<"selectorOptions">, hops = 0): Promise<string> => {
      if (id === args.setId || hops > 16) return "";
      const cached = labels.get(id);
      if (cached !== undefined) return cached;
      const row = await ctx.db.get(id);
      if (!row) return "";
      const above = row.parentId ? await labelOf(row.parentId, hops + 1) : "";
      const label = above ? `${above} / ${row.value}` : row.value;
      labels.set(id, label);
      return label;
    };
    const leaves: Array<{ leafId: Id<"selectorOptions">; label: string }> = [];
    for (const leafId of args.leafIds) leaves.push({ leafId, label: await labelOf(leafId) });
    return {
      set: setLabel || set.value,
      sportId: (await findSportForSelectorOption(ctx, args.setId)) ?? null,
      leaves,
    };
  },
});

const claimHoldValidator = v.union(
  v.literal("waitingOnSource"),
  v.literal("tidyUpFirst"),
  v.literal("lookingUpTeams"),
  v.null(),
);

const buildValidator = v.object({
  leafId: v.id("selectorOptions"),
  job: v.union(
    v.null(),
    v.object({
      kind: v.union(v.literal("checklist"), v.literal("parallel")),
      status: v.string(),
      failure: v.optional(v.string()),
    }),
  ),
  /** A queued parallel job whose source resolves: the leaf its cards are copied from. */
  source: v.optional(v.object({ leafId: v.id("selectorOptions") })),
});
type BuildRead = {
  leafId: Id<"selectorOptions">;
  job: { kind: "checklist" | "parallel"; status: string; failure?: string } | null;
  source?: { leafId: Id<"selectorOptions"> };
};

/**
 * Each leaf's set-up job, and for every queued parallel job the source it
 * waits on (`resolveBuildSource`). The source's hold is read once per distinct
 * source (`worklistSourceHold`), not once per parallel. Internal.
 */
export const worklistBuild = internalQuery({
  args: { leafIds: v.array(v.id("selectorOptions")) },
  returns: v.array(buildValidator),
  handler: async (ctx, args): Promise<BuildRead[]> => {
    const now = Date.now();
    const out: BuildRead[] = [];
    for (const leafId of args.leafIds) {
      const job = await ctx.db
        .query("setUpJobs")
        .withIndex("by_leaf", (q) => q.eq("leafId", leafId))
        .first();
      if (!job) {
        out.push({ leafId, job: null });
        continue;
      }
      const status = displayStatus(job, now);
      const read: BuildRead = {
        leafId,
        job: {
          kind: job.kind,
          status,
          ...(job.failure !== undefined ? { failure: job.failure } : {}),
        },
      };
      if (job.kind === "parallel" && status === "queued") {
        const leaf = await ctx.db.get(leafId);
        const resolved = leaf ? await resolveBuildSource(ctx, leaf) : null;
        if (leaf && resolved && resolved.status === "ok") {
          read.source = { leafId: resolved.source._id };
        }
      }
      out.push(read);
    }
    return out;
  },
});

/**
 * The hold a source leaf puts on the parallels built from it, `setUp.claim`'s
 * answer (`sourceClaimHold`, the same function). One source per call: its card
 * scan is the expensive read, and every parallel of that source shares it. Internal.
 */
export const worklistSourceHold = internalQuery({
  args: { sourceLeafId: v.id("selectorOptions") },
  returns: claimHoldValidator,
  handler: async (ctx, args): Promise<ParallelClaimHold | null> =>
    await sourceClaimHold(ctx, args.sourceLeafId, Date.now()),
});

/** Display names for teams and players. Internal. */
export const worklistNames = internalQuery({
  args: { teamIds: v.array(v.id("teams")), playerIds: v.array(v.id("players")) },
  returns: v.object({
    teams: v.array(v.object({ id: v.string(), name: v.string() })),
    players: v.array(v.object({ id: v.string(), name: v.string() })),
  }),
  handler: async (ctx, args) => {
    const teams: Array<{ id: string; name: string }> = [];
    for (const id of args.teamIds) {
      const team = await ctx.db.get(id);
      if (team) teams.push({ id, name: teamFullName(team) });
    }
    const players: Array<{ id: string; name: string }> = [];
    for (const id of args.playerIds) {
      const player = await ctx.db.get(id);
      if (player) players.push({ id, name: player.name });
    }
    return { teams, players };
  },
});

const nameEvidenceItemValidator = v.object({
  key: v.string(),
  cardId: v.id("cardChecklist"),
  kind: v.union(v.literal("player"), v.literal("team")),
  name: v.string(),
  sportId: v.id("selectorOptions"),
  historyPlayerIds: v.optional(v.array(v.id("players"))),
  preselect: v.optional(
    v.object({
      playerId: v.id("players"),
      sportId: v.id("selectorOptions"),
      sportValue: v.string(),
      reason: v.union(v.literal("priorYearProduct"), v.literal("onlyNamesake")),
    }),
  ),
  candidateTeamIds: v.optional(v.array(v.id("teams"))),
});

/** What `nameLookupAnswer` says for each name, as plain JSON. Internal. */
export const worklistNameEvidence = internalQuery({
  args: { items: v.array(nameEvidenceItemValidator) },
  returns: v.array(v.object({ key: v.string(), evidence: v.any() })),
  handler: async (ctx, args) => {
    if (args.items.length > WORKLIST_NAME_EVIDENCE_PAGE) {
      throw new ConvexError(`At most ${WORKLIST_NAME_EVIDENCE_PAGE} names per evidence read.`);
    }
    const out: Array<{ key: string; evidence: Record<string, unknown> }> = [];
    for (const item of args.items) {
      let evidence: Record<string, unknown>;
      try {
        const answer = await nameLookupAnswer(ctx, {
          cardId: item.cardId,
          kind: item.kind,
          name: item.name,
          sportId: item.sportId,
          ...(item.historyPlayerIds ? { historyPlayerIds: item.historyPlayerIds } : {}),
          ...(item.preselect ? { preselect: item.preselect } : {}),
        });
        const enrichment = answer.enrichment;
        const candidates = enrichment?.existingCandidates ?? [];
        const { existingCandidates: omitted, preselect, ...echoed } = enrichment ?? ({} as Enrichment);
        void omitted;
        evidence = {
          lookup: {
            status: answer.status,
            ...(answer.missing ? { missing: true } : {}),
          },
          candidates: candidates.slice(0, WORKLIST_CANDIDATES_MAX),
          // The lookup lists at most 32 same-name players (NEO-873) and does not count the rest: a
          // full list may be a cut one, and says so.
          candidatesCapped: candidates.length >= WORKLIST_CANDIDATES_MAX,
          ...(preselect ? { preselect } : {}),
          ...(item.historyPlayerIds ? { setHistoryPlayerIds: item.historyPlayerIds } : {}),
          ...(enrichment ? { echoed } : {}),
        };
      } catch (error) {
        evidence = {
          lookup: {
            status: "error",
            reason: error instanceof ConvexError ? String(error.data) : "The lookup could not be read.",
          },
          candidates: [],
          candidatesCapped: false,
        };
      }
      if (item.candidateTeamIds && item.candidateTeamIds.length > 0) {
        const rows: Array<Doc<"teams">> = [];
        for (const teamId of item.candidateTeamIds) {
          const team = await ctx.db.get(teamId);
          if (team) rows.push(team);
        }
        // NEO-991 — two teams of one name are told apart by league.
        const names = await teamChoiceLabels(ctx, rows, { years: false });
        evidence.candidateTeams = rows.map((team, i) => ({ teamId: team._id, name: names[i] }));
      }
      out.push({ key: item.key, evidence });
    }
    return out;
  },
});

const teamEvidenceItemValidator = v.object({
  key: v.string(),
  leafId: v.id("selectorOptions"),
  playerIds: v.array(v.id("players")),
  batchSets: v.array(v.array(v.id("teams"))),
  held: v.union(
    v.literal("setNoTeam"),
    v.literal("listing"),
    v.literal("checklist"),
    v.null(),
  ),
  /** The listing's printed team name, when the card has one: shown as choices only. */
  listedTeamName: v.optional(v.string()),
  sportId: v.union(v.id("selectorOptions"), v.null()),
});

/**
 * What the Tidy Up team tile shows for one card's line: `teamSuggestionsImpl`
 * through `buildTeamLine`, with the listing's printed team name offered as
 * choices (`erasByNameAndSportImpl`), never preselected. Internal.
 */
export const worklistTeamEvidence = internalQuery({
  args: { items: v.array(teamEvidenceItemValidator) },
  returns: v.array(v.object({ key: v.string(), evidence: v.any() })),
  handler: async (ctx, args) => {
    if (args.items.length > WORKLIST_TEAM_EVIDENCE_PAGE) {
      throw new ConvexError(`At most ${WORKLIST_TEAM_EVIDENCE_PAGE} team lines per evidence read.`);
    }
    const out: Array<{ key: string; evidence: Record<string, unknown> }> = [];
    for (const item of args.items) {
      const res =
        item.playerIds.length > 0
          ? await teamSuggestionsImpl(ctx, {
              selectorOptionId: item.leafId,
              players: item.playerIds.map((playerId) => ({ playerId })),
            })
          : undefined;
      const playerIds = item.playerIds as string[];
      const evidence = res
        ? new Map<string, PlayerEvidence>(
            playerIds.flatMap((id, i) => (res.players[i] ? [[id, res.players[i]] as const] : [])),
          )
        : undefined;
      const line = buildTeamLine({
        playerIds,
        evidence,
        batchSets: item.batchSets,
        held: item.held as TeamHold | null,
        setYear: res?.setYear ?? null,
      });

      const names = new Map<string, string>();
      for (const id of new Set(line.options.map((o) => o.teamId as string))) {
        const option = line.options.find((o) => o.teamId === id);
        if (option?.name) {
          names.set(id, option.name);
          continue;
        }
        const team = await ctx.db.get(id as Id<"teams">);
        names.set(id, team ? teamFullName(team) : "Team");
      }
      // NEO-991 — two teams of one name are told apart by league.
      const count = new Map<string, number>();
      for (const name of names.values()) count.set(name, (count.get(name) ?? 0) + 1);
      const shared: Array<Doc<"teams">> = [];
      for (const [id, name] of names) {
        if ((count.get(name) ?? 0) < 2) continue;
        const team = await ctx.db.get(id as Id<"teams">);
        if (team) shared.push(team);
      }
      const labels = await teamChoiceLabels(ctx, shared, { years: false });
      shared.forEach((team, i) => names.set(team._id, labels[i]));
      const players: Array<{ playerId: string; name: string }> = [];
      for (const id of playerIds) {
        const player = await ctx.db.get(id as Id<"players">);
        if (player) players.push({ playerId: id, name: player.name });
      }
      const nameOfPlayer = new Map(players.map((p) => [p.playerId, p.name] as const));
      const suggested = new Set<string>(line.suggestion as string[]);
      const options = line.options.map((o) => ({
        teamId: o.teamId as string,
        name: names.get(o.teamId as string) ?? "Team",
        preselected: suggested.has(o.teamId as string),
        players: o.playerIds.map((playerId) => ({
          playerId,
          name: nameOfPlayer.get(playerId) ?? "",
          // The player's years with the team, for the chips that are not preselected.
          years: (res?.players[playerIds.indexOf(playerId)]?.stints ?? [])
            .filter((s) => s.teamId === o.teamId)
            .map((s) => ({ fromYear: s.fromYear, ...(s.toYear !== undefined ? { toYear: s.toYear } : {}) })),
        })),
      }));

      const listed = item.listedTeamName?.trim() ?? "";
      const eras =
        listed !== "" && item.sportId
          ? await erasByNameAndSportImpl(ctx, { name: listed, sportId: item.sportId })
          : [];
      out.push({
        key: item.key,
        evidence: {
          lookup: { status: "ready" },
          setYear: res?.setYear ?? null,
          players,
          suggestion: line.suggestion.map((teamId) => ({
            teamId: teamId as string,
            name: names.get(teamId as string) ?? "Team",
          })),
          options,
          held: line.held,
          source: line.source,
          tie: line.tie,
          noYear: line.noYear,
          disagree: line.disagree,
          ...(line.uncoveredSetYear !== undefined ? { uncoveredSetYear: line.uncoveredSetYear } : {}),
          ...(listed !== ""
            ? {
                listed: {
                  name: listed,
                  // A choice, never a pick (invariant 8).
                  choices: eras.map((era) => ({ teamId: era._id as string, label: era.label })),
                },
              }
            : {}),
        },
      });
    }
    return out;
  },
});

// ─── the action ────────────────────────────────────────────────────────────

/** One leaf, scanned. */
type LeafScan = {
  leafId: Id<"selectorOptions">;
  info: LeafInfo;
  total: number;
  fix: number;
  check: number;
  awaiting: number;
  cards: Map<string, FlaggedCard>;
  lite: LiteCard[];
  gateItems: Map<string, GateItem>;
  setPickNames: Set<string>;
};

const NO_INFO: LeafInfo = { sportId: null, setYear: null, noTeam: false };

/** `fn` over `items`, `size` at a time, in order. */
async function inChunks<T, R>(items: readonly T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let at = 0; at < items.length; at += size) {
    out.push(...(await Promise.all(items.slice(at, at + size).map(fn))));
  }
  return out;
}

function hasPendingNames(card: FlaggedCard): boolean {
  return card.items.some((i) => i.kind === "playerName" || i.kind === "teamName");
}

/** A leaf's own cards, page by page. */
async function scanLeaf(ctx: ActionCtx, leafId: Id<"selectorOptions">): Promise<LeafScan> {
  const scan: LeafScan = {
    leafId,
    info: NO_INFO,
    total: 0,
    fix: 0,
    check: 0,
    awaiting: 0,
    cards: new Map(),
    lite: [],
    gateItems: new Map(),
    setPickNames: new Set(),
  };
  let cursor: string | null = null;
  for (;;) {
    const page: LeafPage = await ctx.runQuery(internal.tidyWorklist.worklistLeafPage, {
      leafId,
      cursor,
    });
    if (page.info) scan.info = page.info;
    scan.total += page.total;
    scan.fix += page.fix;
    scan.check += page.check;
    scan.awaiting += page.awaiting;
    for (const card of page.cards) scan.cards.set(card.cardId, card);
    scan.lite.push(...page.lite);
    if (scan.total > WORKLIST_LEAF_CARDS_MAX) {
      throw new ConvexError(
        `A checklist holds more than ${WORKLIST_LEAF_CARDS_MAX} cards, more than a worklist reads. Ask for the leaves around it with leafIds.`,
      );
    }
    if (page.isDone) break;
    cursor = page.continueCursor;
  }
  return scan;
}

/**
 * The career gaps of a chunk's leaves, read the way the walk reads them
 * (`careerGapPairs`: single-player cards, the same sort and 1,024 cut per leaf),
 * with the pairs de-duplicated across the whole call and answered
 * `COVERAGE_PAIRS_PER_INTERNAL_READ` at a time. A gap lifts its card into the
 * rule's whole answer for the card (`worklistGapCards`).
 */
async function applyCareerGaps(
  ctx: ActionCtx,
  scans: LeafScan[],
  covered: Map<string, boolean>,
): Promise<void> {
  const coverageKey = (
    sportId: string,
    setYear: number,
    p: { playerId: string; teamId: string; role?: "manager" },
  ) => `${sportId}|${setYear}|${p.playerId}|${p.teamId}|${p.role ?? ""}`;
  const forLeaf = new Map<string, CareerGapPair[]>();
  const wanted = new Map<string, { sportId: Id<"selectorOptions">; setYear: number; pairs: Map<string, CareerGapPair> }>();
  for (const scan of scans) {
    const { sportId, setYear } = scan.info;
    if (!sportId || setYear === null) continue;
    const pairs = careerGapPairs(
      scan.lite.map((c) => ({
        _id: c.cardId,
        selectorOptionId: scan.leafId,
        playerIds: c.playerIds,
        teamOnCardIds: c.teamIds,
        attributes: c.attributes,
      })),
    );
    forLeaf.set(scan.leafId, pairs);
    for (const pair of pairs) {
      const key = coverageKey(sportId, setYear, pair);
      if (covered.has(key)) continue;
      const group = wanted.get(`${sportId}|${setYear}`) ?? { sportId, setYear, pairs: new Map() };
      group.pairs.set(key, pair);
      wanted.set(`${sportId}|${setYear}`, group);
    }
  }
  for (const group of wanted.values()) {
    const entries = [...group.pairs.entries()];
    for (let at = 0; at < entries.length; at += COVERAGE_PAIRS_PER_INTERNAL_READ) {
      const slice = entries.slice(at, at + COVERAGE_PAIRS_PER_INTERNAL_READ);
      const results = await ctx.runQuery(internal.careerCoverage.coverageForPairs, {
        sportId: group.sportId,
        setYear: group.setYear,
        pairs: slice.map(([, p]) => ({
          playerId: p.playerId,
          teamId: p.teamId,
          ...(p.role ? { role: p.role } : {}),
        })),
      });
      for (const r of results) {
        covered.set(
          coverageKey(group.sportId, group.setYear, {
            playerId: r.playerId,
            teamId: r.teamId as string,
            ...(r.role ? { role: r.role } : {}),
          }),
          r.covered,
        );
      }
    }
  }

  for (const scan of scans) {
    const { sportId, setYear } = scan.info;
    const pairs = forLeaf.get(scan.leafId);
    if (!sportId || setYear === null || !pairs || pairs.length === 0) continue;
    const held = pairs.filter((p) => covered.get(coverageKey(sportId, setYear, p)) === false);
    if (held.length === 0) continue;
    const gapsByCard = careerGapsByCardFrom(
      scan.lite.map((c) => ({
        _id: c.cardId,
        selectorOptionId: scan.leafId,
        playerIds: c.playerIds,
        teamOnCardIds: c.teamIds,
        attributes: c.attributes,
      })),
      held,
    );
    const ids = [...gapsByCard.keys()];
    for (let at = 0; at < ids.length; at += GAP_CARDS_PER_READ) {
      const gaps = ids.slice(at, at + GAP_CARDS_PER_READ).flatMap((cardId) =>
        (gapsByCard.get(cardId) ?? []).map((g) => ({
          cardId: cardId as Id<"cardChecklist">,
          playerId: g.playerId,
          teamId: g.teamId,
        })),
      );
      const reread = await ctx.runQuery(internal.tidyWorklist.worklistGapCards, {
        leafId: scan.leafId,
        gaps,
      });
      for (const card of reread) {
        const before = scan.cards.get(card.cardId)?.level;
        if (before === "fix") scan.fix -= 1;
        else if (before === "check") scan.check -= 1;
        if (card.level === "fix") scan.fix += 1;
        else scan.check += 1;
        scan.cards.set(card.cardId, card);
      }
    }
  }
}

/** The facts the walk reads when it opens, for a leaf with names waiting. A failed call holds nothing back. */
async function readFacts(ctx: ActionCtx, scan: LeafScan): Promise<void> {
  if (![...scan.cards.values()].some(hasPendingNames)) return;
  try {
    const facts = await tidyLeafFactsImpl(ctx, { selectorOptionId: scan.leafId });
    takeFactsInto(facts, scan.gateItems, scan.setPickNames);
  } catch {
    // Missing data is not a claim: the names are asked without it.
  }
}

/** The questions a set of scans asks (everything but the cards' hold flag, which needs the build). */
function questionsOf(
  scans: readonly LeafScan[],
  names: { team: (id: string) => string; player: (id: string) => string },
  holdLeaves: ReadonlySet<string>,
  setSportId: string,
  includeWaiting: boolean,
): Question[] {
  const byLeaf = new Map(scans.map((s) => [s.leafId as string, s] as const));
  const cards: WorklistCard[] = [];
  for (const scan of scans) {
    const sorted = [...scan.cards.values()].sort(compareQuestionCards);
    for (const card of sorted) {
      cards.push({
        cardId: card.cardId,
        leafId: scan.leafId,
        cardNumber: card.cardNumber,
        createdAt: card.createdAt,
        cardName: card.cardName,
        level: card.level,
        items: card.items,
        playerIds: card.playerIds,
        ...(card.pendingPlayerNames ? { pendingPlayerNames: card.pendingPlayerNames } : {}),
        teamIds: card.teamIds,
        ...(card.bscTeamName !== undefined ? { bscTeamName: card.bscTeamName } : {}),
        ...(card.teamCheckOutcome !== undefined ? { teamCheckOutcome: card.teamCheckOutcome } : {}),
        awaitingTeamLookup: card.awaitingTeamLookup,
        holdsParallels: card.holds && holdLeaves.has(scan.leafId),
        listingTitle: card.listingTitle,
        ...(card.stickerCaption !== undefined ? { stickerCaption: card.stickerCaption } : {}),
        ...(card.cardVariation !== undefined ? { cardVariation: card.cardVariation } : {}),
        ...(card.sourceDisagreements ? { sourceDisagreements: card.sourceDisagreements } : {}),
      });
    }
  }
  return groupQuestions(cards, {
    includeWaiting,
    sportOf: (leafId, kind, name) => {
      const scan = byLeaf.get(leafId);
      return (
        defaultSportFrom(
          scan?.gateItems.get(nameKeyOf(kind, name)),
          (scan?.info.sportId ?? setSportId) as Id<"selectorOptions">,
        ) ?? setSportId
      );
    },
    teamLabel: names.team,
    playerLabel: names.player,
  });
}

/** An upper bound on the questions a leaf can add: every item of every card that asks. */
function questionBound(scan: LeafScan, includeWaiting: boolean): number {
  let n = 0;
  for (const card of scan.cards.values()) {
    if (includeWaiting || !card.awaitingTeamLookup) n += card.items.length;
  }
  return n;
}

/** How many of `items`, from the first, weigh at most `budget` bytes as JSON: at least one. */
function fitting(items: readonly unknown[], budget: number): number {
  const encoder = new TextEncoder();
  let used = 0;
  let n = 0;
  for (; n < items.length; n += 1) {
    used += encoder.encode(JSON.stringify(items[n])).length;
    if (used > budget && n > 0) break;
  }
  return n;
}

const answerOptionValidator = v.object({
  kind: v.string(),
  takes: v.array(v.string()),
  note: v.optional(v.string()),
});

const questionCardValidator = v.object({
  cardId: v.string(),
  leafId: v.string(),
  cardNumber: v.string(),
  cardName: v.string(),
  teams: v.array(v.object({ teamId: v.string(), name: v.string() })),
  detail: v.optional(v.any()),
  awaiting: v.optional(v.literal(true)),
});

const worklistQuestionValidator = v.object({
  key: v.string(),
  level: levelValidator,
  kind: v.string(),
  printed: v.optional(v.string()),
  sportId: v.optional(v.string()),
  leafId: v.optional(v.string()),
  cards: v.array(questionCardValidator),
  cardCount: v.number(),
  cardsMore: v.number(),
  teamsDiffer: v.optional(v.boolean()),
  /** Some card on it keeps parallels waiting on this leaf from building; these sort first. */
  holdsParallels: v.boolean(),
  /** NEO-1147: every card on it is still waiting on the team lookup. */
  awaiting: v.optional(v.literal(true)),
  evidence: v.any(),
  answers: v.array(answerOptionValidator),
});

const holdReasonValidator = v.union(
  v.literal("waitingOnSource"),
  v.literal("tidyUpFirst"),
  v.literal("lookingUpTeams"),
);

const worklistResultValidator = v.object({
  set: v.object({ setId: v.id("selectorOptions"), label: v.string() }),
  /** Every leaf asked for is covered and every question of theirs listed. */
  complete: v.boolean(),
  /**
   * Pass it back as `cursor` to carry on, whether or not this page's questions
   * were answered first. Opaque. Null once `complete`.
   */
  continueCursor: v.union(v.string(), v.null()),
  counts: v.object({
    /** Leaves this call covered, and how many the set (or `leafIds`) has in all. */
    leaves: v.number(),
    leavesTotal: v.number(),
    cards: v.number(),
    fix: v.number(),
    check: v.number(),
    awaitingTeamLookup: v.number(),
    /** NEO-1147: distinct names on cards still waiting on the team lookup. */
    namesAwaitingLookup: v.number(),
    /** Questions listed (`countsOnly`: how many there are, none listed). */
    questions: v.number(),
    /** Questions of this page's leaves not listed yet: they come on the next pages. */
    questionsMore: v.number(),
  }),
  leaves: v.array(
    v.object({
      leafId: v.id("selectorOptions"),
      label: v.string(),
      total: v.number(),
      fix: v.number(),
      check: v.number(),
      awaitingTeamLookup: v.number(),
      namesAwaitingLookup: v.number(),
      build: v.optional(
        v.object({
          status: v.string(),
          failure: v.optional(v.string()),
          holdBy: v.optional(v.object({ leafId: v.id("selectorOptions"), reason: holdReasonValidator })),
        }),
      ),
    }),
  ),
  questions: v.array(worklistQuestionValidator),
});

type WorklistQuestion = Omit<Question, "first"> & {
  evidence: Record<string, unknown>;
  answers: ReturnType<typeof answersFor>;
};
type WorklistResult = {
  set: { setId: Id<"selectorOptions">; label: string };
  complete: boolean;
  continueCursor: string | null;
  counts: {
    leaves: number;
    leavesTotal: number;
    cards: number;
    fix: number;
    check: number;
    awaitingTeamLookup: number;
    namesAwaitingLookup: number;
    questions: number;
    questionsMore: number;
  };
  leaves: Array<{
    leafId: Id<"selectorOptions">;
    label: string;
    total: number;
    fix: number;
    check: number;
    awaitingTeamLookup: number;
    namesAwaitingLookup: number;
    build?: {
      status: string;
      failure?: string;
      holdBy?: { leafId: Id<"selectorOptions">; reason: "waitingOnSource" | "tidyUpFirst" | "lookingUpTeams" };
    };
  }>;
  questions: WorklistQuestion[];
};

type WorklistArgs = {
  setId: Id<"selectorOptions">;
  leafIds?: Array<Id<"selectorOptions">>;
  cursor?: string;
  budgetMs?: number;
  questionsMax?: number;
  countsOnly?: boolean;
  mustFix?: boolean;
  withLeaves?: boolean;
  includeWaiting?: boolean;
  /** Tests only (`setWorklistAs`): the page bounds. */
  pageCardsMax?: number;
  pageBytesMax?: number;
};

/** The set's questions, one page. Reads only; nothing is written. */
export async function setWorklistPass(ctx: ActionCtx, args: WorklistArgs): Promise<WorklistResult> {
  const started = Date.now();
  const budget = args.budgetMs ?? WORKLIST_BUDGET_MS;
  const questionsMax = Math.max(
    1,
    Math.min(WORKLIST_QUESTIONS_MAX, Math.floor(args.questionsMax ?? WORKLIST_QUESTIONS_MAX)),
  );
  const cardsMax = args.pageCardsMax ?? WORKLIST_PAGE_CARDS_MAX;
  const bytesMax = args.pageBytesMax ?? WORKLIST_PAGE_BYTES_MAX;
  const countsOnly = args.countsOnly === true;
  const includeWaiting = args.includeWaiting === true;

  // 1. The leaves, in tree order. Past the cap the call is refused, not cut short.
  if (args.leafIds && args.leafIds.length > WORKLIST_LEAVES_MAX) {
    throw new ConvexError(
      `That is ${args.leafIds.length} checklists, more than ${WORKLIST_LEAVES_MAX} a worklist reads. Ask for fewer.`,
    );
  }
  const all = await ctx.runQuery(internal.tidyOpenPass.setLeaves, { setId: args.setId });
  if (all.length > WORKLIST_LEAVES_MAX) {
    throw new ConvexError(
      `This set has ${all.length} checklists, more than ${WORKLIST_LEAVES_MAX} a worklist reads. Ask for part of it with leafIds.`,
    );
  }
  let wanted = all;
  if (args.leafIds) {
    const inSet = new Set(all.map((id) => id as string));
    const stray = args.leafIds.filter((id) => !inSet.has(id as string));
    if (stray.length > 0) {
      throw new ConvexError(`${stray.length} of those checklists are not in this set.`);
    }
    const asked = new Set(args.leafIds.map((id) => id as string));
    wanted = all.filter((id) => asked.has(id as string));
  }
  // The cursor is a leaf id (carry on after it) or a place inside a page's questions.
  // One that names no leaf starts over: a worklist is safe to ask again.
  const inside = args.cursor ? decodeQuestionCursor(args.cursor) : null;
  const leafCursor = inside ? inside.from : (args.cursor ?? "");
  const after = leafCursor === "" ? -1 : wanted.findIndex((id) => (id as string) === leafCursor);
  const from = after < 0 ? "" : leafCursor;
  // A counts-only call lists no question, so it has no place inside a page to hold.
  const resume = inside && !countsOnly && (inside.from === "" || after >= 0) ? inside : null;
  const todo = wanted.slice(after + 1);

  // 2. Scan the leaves until the budget, the card bound or the question cap. A page that
  // carries on inside its leaves takes the same number again. The cursor is the caller's to
  // write, so that number is no licence: it stops at twice the card bound, or at the budget.
  const span = resume?.span;
  const cardsCeiling = span === undefined ? cardsMax : cardsMax * 2;
  const covered = new Map<string, boolean>();
  const accepted: LeafScan[] = [];
  let upper = 0;
  let cards = 0;
  let full = false;
  while (!full && accepted.length < Math.min(todo.length, span ?? todo.length)) {
    if (accepted.length > 0 && Date.now() - started >= budget) break;
    const room = Math.min(WORKLIST_LEAF_CONCURRENCY, (span ?? todo.length) - accepted.length);
    const next = todo.slice(accepted.length, accepted.length + room);
    // As many at once as their stored counts fit in what is left of the page.
    const counts = await ctx.runQuery(internal.tidyWorklist.worklistLeafCounts, { leafIds: next });
    let size = 0;
    let planned = cards;
    for (const count of counts) {
      planned += count ?? CARD_LOAD_PAGE;
      const over = planned > cardsCeiling;
      if (over && (size > 0 || (count !== null && accepted.length > 0))) break;
      size += 1;
    }
    if (size === 0) break;
    const scans = await Promise.all(next.slice(0, size).map((leafId) => scanLeaf(ctx, leafId)));
    await applyCareerGaps(ctx, scans, covered);
    await Promise.all(scans.map((scan) => readFacts(ctx, scan)));
    for (const scan of scans) {
      const bound = questionBound(scan, includeWaiting);
      if (accepted.length > 0) {
        if (cards + scan.total > cardsCeiling) {
          full = true;
          break;
        }
      }
      // (Leaves that ask nothing never fill a page: `upper` is 0.) The bound is the fixed one:
      // `questionsMax` cuts the listing below, never which leaves are read and counted.
      if (span === undefined && upper > 0 && upper + bound > WORKLIST_QUESTIONS_MAX) {
        // The bound is an upper bound; the grouped count decides.
        const trial = questionsOf([...accepted, scan], noNames, new Set(), "", includeWaiting).filter(
          (q) => !args.mustFix || q.level === "fix",
        ).length;
        if (trial > WORKLIST_QUESTIONS_MAX) {
          full = true;
          break;
        }
      }
      accepted.push(scan);
      upper += bound;
      cards += scan.total;
    }
  }
  const remaining = todo.length - accepted.length;
  // A resumed page that stopped short of its leaves drops its place: it lists those it did take
  // from the start, so a question may come twice but none is missed, and the next span is smaller.
  const position = resume && accepted.length >= Math.min(todo.length, resume.span) ? resume : null;

  // 3. Labels, the build, and the names the cards print.
  const withLeaves = args.withLeaves !== false;
  const labelChunks = chunkOf(withLeaves ? accepted.map((s) => s.leafId) : [], 50);
  if (labelChunks.length === 0) labelChunks.push([]);
  const labelPages = await inChunks(labelChunks, 1, (ids) =>
    ctx.runQuery(internal.tidyWorklist.worklistLabels, { setId: args.setId, leafIds: ids }),
  );
  const setLabel = labelPages[0].set;
  const setSportId = labelPages[0].sportId;
  const labelOf = new Map(labelPages.flatMap((p) => p.leaves.map((l) => [l.leafId as string, l.label] as const)));

  const builds = (
    await inChunks(chunkOf(accepted.map((s) => s.leafId), 100), 1, (ids) =>
      ctx.runQuery(internal.tidyWorklist.worklistBuild, { leafIds: ids }),
    )
  ).flat();
  const scanOf = new Map(accepted.map((s) => [s.leafId as string, s] as const));
  // `setUp.claim`'s hold on each DISTINCT source, read once (its card scan is the costly part).
  const sourceIds = [...new Set(builds.flatMap((b) => (b.source ? [b.source.leafId as string] : [])))];
  const holdOfSource = new Map(
    (
      await inChunks(sourceIds, 4, (id) =>
        ctx.runQuery(internal.tidyWorklist.worklistSourceHold, { sourceLeafId: id as Id<"selectorOptions"> }),
      )
    ).map((hold, i) => [sourceIds[i], hold] as const),
  );
  // A source whose cards hold the parallels back: pink, or a lookup waiting.
  const holdLeaves = new Set<string>(
    sourceIds.filter((id) => holdOfSource.get(id) === "tidyUpFirst" || holdOfSource.get(id) === "lookingUpTeams"),
  );

  const needTeams = new Set<string>();
  const needPlayers = new Set<string>();
  for (const scan of accepted) {
    for (const card of scan.cards.values()) {
      for (const id of card.teamIds) needTeams.add(id);
      for (const item of card.items) {
        if (item.kind === "careerGap") {
          needPlayers.add(item.playerId);
          needTeams.add(item.teamId);
        }
      }
    }
  }
  const teamNames = new Map<string, string>();
  const playerNames = new Map<string, string>();
  const nameReads = [
    ...chunkOf([...needTeams], 100).map((ids) => ({ teams: ids, players: [] as string[] })),
    ...chunkOf([...needPlayers], 100).map((ids) => ({ teams: [] as string[], players: ids })),
  ];
  for (const read of await inChunks(nameReads, 4, (r) =>
    ctx.runQuery(internal.tidyWorklist.worklistNames, {
      teamIds: r.teams as Array<Id<"teams">>,
      playerIds: r.players as Array<Id<"players">>,
    }),
  )) {
    for (const t of read.teams) teamNames.set(t.id, t.name);
    for (const p of read.players) playerNames.set(p.id, p.name);
  }
  const names = {
    team: (id: string) => teamNames.get(id) ?? "Team",
    player: (id: string) => playerNames.get(id) ?? "Player",
  };

  // 4. The leaves' rows, then the questions, parallel holders first, up to the page's bounds.
  const buildOf = new Map(builds.map((b) => [b.leafId as string, b] as const));
  const leaves = (withLeaves ? accepted : []).map((scan) => {
    const b = buildOf.get(scan.leafId as string);
    let build: WorklistResult["leaves"][number]["build"];
    if (b?.job) {
      build = { status: b.job.status, ...(b.job.failure !== undefined ? { failure: b.job.failure } : {}) };
      if (b.source) {
        const reason = holdOfSource.get(b.source.leafId as string) ?? undefined;
        if (reason) build.holdBy = { leafId: b.source.leafId, reason };
      }
    }
    return {
      leafId: scan.leafId,
      label: labelOf.get(scan.leafId as string) ?? "",
      total: scan.total,
      fix: scan.fix,
      check: scan.check,
      awaitingTeamLookup: scan.awaiting,
      namesAwaitingLookup: namesAwaitingLookupKeys(scan.cards.values()).size,
      ...(build ? { build } : {}),
    };
  });
  const grouped = questionsOf(accepted, names, holdLeaves, setSportId ?? "", includeWaiting).filter(
    (q) => !args.mustFix || q.level === "fix",
  );
  const leafIndex = new Map(accepted.map((s, i) => [s.leafId as string, i] as const));
  const indexOfLeaf = (leafId: string) => leafIndex.get(leafId) ?? 0;
  const pending = position ? questionsAfter(grouped, position.after, indexOfLeaf) : grouped;
  const room = bytesMax - new TextEncoder().encode(JSON.stringify(leaves)).length;
  // Cut by the cards' weight before the evidence is read, then again with it.
  const cut = (list: Question[], wanted: number) =>
    list.slice(0, pageLength(list, wanted, indexOfLeaf, position?.after));
  const capped = countsOnly ? [] : cut(pending, questionsMax);
  const asked = cut(capped, fitting(capped, room));

  // 5. Evidence: name lookups 50 at a time, team lines a few at a time.
  const evidence = new Map<string, Record<string, unknown>>();
  const nameItems: Array<NameEvidenceItem> = [];
  const teamItems: Array<TeamEvidenceItem> = [];
  const rows = new Map<string, FlaggedCard>();
  for (const scan of accepted) for (const card of scan.cards.values()) rows.set(card.cardId, card);
  for (const q of asked) {
    const first = q.cards[0];
    if (!first) continue;
    const scan = scanOf.get(first.leafId);
    if (q.kind === "playerName" || q.kind === "teamName") {
      const kind = q.kind === "playerName" ? "player" : "team";
      const fact = scan?.gateItems.get(nameKeyOf(kind, q.printed ?? ""));
      const item = withHoldFactsFrom(
        (k, n) => scan?.gateItems.get(nameKeyOf(k, n)),
        first.cardId,
        { kind, name: q.printed ?? "", sportId: q.sportId as Id<"selectorOptions"> },
      );
      nameItems.push({
        key: q.key,
        cardId: first.cardId as Id<"cardChecklist">,
        kind,
        name: q.printed ?? "",
        sportId: q.sportId as Id<"selectorOptions">,
        ...(item.historyPlayerIds ? { historyPlayerIds: item.historyPlayerIds } : {}),
        ...(item.preselect ? { preselect: item.preselect } : {}),
        ...(fact?.candidateTeamIds ? { candidateTeamIds: fact.candidateTeamIds } : {}),
      });
      const extra: Record<string, unknown> = {};
      if (fact?.noExistingMatch) extra.noExistingMatch = true;
      if (fact?.candidatePlace) extra.candidatePlace = true;
      if (kind === "player" && scan?.setPickNames.has(normalizeEntityName((q.printed ?? "").trim()))) extra.setPick = true;
      if (Object.keys(extra).length > 0) evidence.set(q.key, extra);
    } else if (q.kind === "noTeam") {
      const row = rows.get(first.cardId);
      if (!row || !scan) continue;
      const inputs = teamPrefillInputs({
        row: {
          _id: row.cardId,
          playerIds: row.playerIds,
          bscTeamName: row.bscTeamName,
          teamCheckOutcome: row.teamCheckOutcome,
        },
        leafCards: scan.lite.map((c) => ({ _id: c.cardId, playerIds: c.playerIds, teamOnCardIds: c.teamIds })),
        setNoTeam: scan.info.noTeam,
      });
      teamItems.push({
        key: q.key,
        leafId: scan.leafId,
        playerIds: inputs.playerIds as Array<Id<"players">>,
        batchSets: inputs.batchSets,
        held: inputs.held,
        ...(row.bscTeamName?.trim() ? { listedTeamName: row.bscTeamName.trim() } : {}),
        sportId: scan.info.sportId,
      });
    } else if (q.kind === "autograph") {
      evidence.set(q.key, { formats: [...AUTOGRAPH_FORMATS] });
    }
  }
  const nameReads2 = await inChunks(chunkOf(nameItems, WORKLIST_NAME_EVIDENCE_PAGE), 4, (items) =>
    ctx.runQuery(internal.tidyWorklist.worklistNameEvidence, { items }),
  );
  for (const page of nameReads2) {
    for (const r of page) evidence.set(r.key, { ...(evidence.get(r.key) ?? {}), ...(r.evidence as Record<string, unknown>) });
  }
  const teamReads = await inChunks(chunkOf(teamItems, WORKLIST_TEAM_EVIDENCE_PAGE), 4, (items) =>
    ctx.runQuery(internal.tidyWorklist.worklistTeamEvidence, { items }),
  );
  for (const page of teamReads) for (const r of page) evidence.set(r.key, r.evidence as Record<string, unknown>);

  // 6. The result.
  const weighed: WorklistQuestion[] = asked.map((q) => {
    const { first, ...question } = q;
    void first;
    return { ...question, evidence: evidence.get(q.key) ?? {}, answers: answersFor(q.kind) };
  });
  const listed = cut(asked, fitting(weighed, room)).length;
  const questions = weighed.slice(0, listed);
  const questionsMore = countsOnly ? 0 : pending.length - questions.length;

  const complete = remaining <= 0 && questionsMore === 0;
  const continueCursor = complete
    ? null
    : questionsMore > 0
      ? encodeQuestionCursor({
          from,
          span: accepted.length,
          after: positionAfter(asked.slice(0, questions.length), indexOfLeaf, position?.after),
        })
      : (accepted[accepted.length - 1]?.leafId ?? args.cursor ?? null);
  return {
    set: { setId: args.setId, label: setLabel },
    complete,
    continueCursor,
    counts: {
      leaves: accepted.length,
      leavesTotal: wanted.length,
      cards: accepted.reduce((n, s) => n + s.total, 0),
      fix: accepted.reduce((n, s) => n + s.fix, 0),
      check: accepted.reduce((n, s) => n + s.check, 0),
      awaitingTeamLookup: accepted.reduce((n, s) => n + s.awaiting, 0),
      namesAwaitingLookup: namesAwaitingLookupKeys(accepted.flatMap((s) => [...s.cards.values()])).size,
      questions: countsOnly ? grouped.length : questions.length,
      questionsMore,
    },
    leaves,
    questions,
  };
}

const noNames = { team: (id: string) => id, player: (id: string) => id };

function chunkOf<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size));
  return out;
}

type NameEvidenceItem = {
  key: string;
  cardId: Id<"cardChecklist">;
  kind: "player" | "team";
  name: string;
  sportId: Id<"selectorOptions">;
  historyPlayerIds?: Id<"players">[];
  preselect?: NonNullable<GateItem["preselect"]>;
  candidateTeamIds?: Id<"teams">[];
};
type TeamEvidenceItem = {
  key: string;
  leafId: Id<"selectorOptions">;
  playerIds: Array<Id<"players">>;
  batchSets: Array<Array<Id<"teams">>>;
  held: TeamHold | null;
  listedTeamName?: string;
  sportId: Id<"selectorOptions"> | null;
};

const listingArgs = {
  /**
   * Most questions a page lists, 1 to `WORKLIST_QUESTIONS_MAX` (the default).
   * One card asking more than a cursor remembers is finished on the page.
   */
  questionsMax: v.optional(v.number()),
  /** List no question: the counts (and rows) only. */
  countsOnly: v.optional(v.boolean()),
  /** List the must-fix (pink) questions only; the counts are unchanged. */
  mustFix: v.optional(v.boolean()),
  /** False leaves `leaves` empty (NEO-1148). */
  withLeaves: v.optional(v.boolean()),
  /** NEO-1147: also list the names of cards still waiting on the team lookup. */
  includeWaiting: v.optional(v.boolean()),
};

/**
 * Admin: everything a set still needs, pink and blue, grouped by question, with
 * the evidence and the answers each accepts. Reads only. A call is one page;
 * `complete: false` and a `continueCursor` say to ask again with it.
 */
export const setWorklist = action({
  args: {
    setId: v.id("selectorOptions"),
    leafIds: v.optional(v.array(v.id("selectorOptions"))),
    cursor: v.optional(v.string()),
    /** NEO-928: a shorter budget for a client with a short window; clamped to [5 s, `WORKLIST_BUDGET_MS`]. */
    budgetMs: v.optional(v.number()),
    ...listingArgs,
  },
  returns: worklistResultValidator,
  handler: async (ctx, args): Promise<WorklistResult> => {
    await requireAdmin(ctx);
    return await setWorklistPass(ctx, {
      ...args,
      budgetMs: clampBudgetMs(args.budgetMs, WORKLIST_BUDGET_MS),
    });
  },
});

/**
 * The same for a user the server names (the MCP, the set-building executor).
 * The reads carry no user; the id is the caller's identity for its own log.
 * `budgetMs`, `pageCardsMax` and `pageBytesMax` override the budget and the page bounds (tests). Internal.
 */
export const setWorklistAs = internalAction({
  args: {
    userId: v.string(),
    setId: v.id("selectorOptions"),
    leafIds: v.optional(v.array(v.id("selectorOptions"))),
    cursor: v.optional(v.string()),
    budgetMs: v.optional(v.number()),
    ...listingArgs,
    pageCardsMax: v.optional(v.number()),
    pageBytesMax: v.optional(v.number()),
  },
  returns: worklistResultValidator,
  handler: async (ctx, args): Promise<WorklistResult> => {
    return await setWorklistPass(ctx, args);
  },
});
