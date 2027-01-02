/**
 * NEO-1002 / NEO-1020 / NEO-985 / NEO-1054 / NEO-1029 — read back a set's built
 * cards and correct many of them.
 *
 *   - `list`  public, admin action: the cards of a set or one row, filtered, paged.
 *   - `edit`  public, admin action: corrections to named cards (`edits`) or one
 *             value swapped for another (`swap`). `dryRun` runs the apply's own
 *             mutation and rolls it back, so a preview is the apply's answer.
 *
 * These correct a card's DATA. Every write goes through the card editor's own
 * writers (`updateCardImpl`, `setCardFeatureImpl`), one after another as the
 * editor saves them (players, teams and number; the autograph type; the chips;
 * then the title rebuild), so their checks and what follows from a write
 * (title, description, caption, index rows, the eBay queue) are production's.
 * No title is ever set from here, a title or
 * description somebody typed is kept and said so, and no marketplace link is
 * read beyond "is there one" or ever written.
 *
 * Everything asked about is checked against `setId`. No marketplace id, user id
 * or upstream error text is returned or logged.
 */

import { ConvexError, v, type Infer } from "convex/values";
import {
  action,
  internalMutation,
  internalQuery,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { findSportForSelectorOption } from "./cardChecklist";
import { pageCardPlayerLinksForPlayer } from "./cardPlayerLinks";
import { LISTING_TITLE_MAX } from "./features/listingLimits";
import { queueRetitledCardLater } from "./listingTitleRequeue";
import { playerBelongsToSport } from "./players";
import { MAX_VARIANT_TYPES_PER_SET, resolveBuildSource } from "./parallelChecklistBuild";
import {
  RESTAMP_MAX_PAGES,
  setCardFeatureImpl,
  updateCardImpl,
} from "./selectorOptions";
import {
  generatedDescriptionForms,
  isGeneratedTitle,
  listingInputsForStoredCard,
  newStoredCardReadCache,
} from "./storedCardTitle";
import { variantTypeKind } from "./variantRole";
import { loadTagMap } from "./lib/attributeTagStore";
import type { AttributeTagMap } from "./lib/attributeTags";
import { hasAttribute } from "./lib/cardAttributes";
import { ownSentenceOf } from "./lib/ownSentence";
import { findSetForSelectorOption } from "./lib/selectorAncestry";
import {
  cardCaptionChangeValidator,
  cardChangeValidator,
  cardEditValidator,
  cardFlagValidator,
  cardSwapValidator,
  cardTitleChangeValidator,
  type CardChange,
  type CardEdit,
  type CardSwap,
} from "./lib/cardEdits/shapes";
import {
  applyChipOps,
  cardChanges,
  cardIdentity,
  cardIdentityAfter,
  editInputProblem,
  formatCursor,
  inputKey,
  overwriteRefusal,
  planEdit,
  planSwap,
  planWrites,
  readCursor,
  sameList,
  typedTitleTooLongRefusal,
  type CardNames,
  type CardPlan,
} from "./lib/cardEdits/rules";
import { cleanCardNumberForWrite } from "./lib/cardEdits/cardNumber";
import { sameNumberButForCapitals } from "../lib/cards/card-number";
import { cardSearchFields, foldSearchText, type SearchableCard } from "../lib/cards/card-search";
import { teamFullName } from "../lib/teams/team-name";

type Card = Doc<"cardChecklist">;
type RowId = Id<"selectorOptions">;
type CardId = Id<"cardChecklist">;
type ReadCtx = QueryCtx | MutationCtx;

/** The sizes and budget of both calls. One object so a test can lower them. */
export const CARD_EDIT_LIMITS = {
  /** A call stops starting new work past this and hands back a cursor. */
  budgetMs: 20_000,
  /** Card writes in one mutation. */
  writesPerPage: 10,
  /** Rows one query asks "is this built from that row?" about. */
  carryRows: 50,
  /** Player link rows a swap reads at a time: one page of writes, so the budget is asked between pages. */
  swapLinks: 10,
  /** Cards one read query walks. */
  listScan: 200,
  listDefault: 50,
  listMax: 200,
  /** Applied cards a result lists; the rest are counted in `cardsMore`. */
  appliedListed: 100,
  /** Applied cards marked `otherSport` a result lists, on top of `appliedListed`. */
  otherSportListed: 100,
};
/** Longest `title` or `name` search text. */
export const SEARCH_TEXT_MAX = 100;
/** Rows a call covers, as a worklist does. */
export const ROWS_MAX = 1000;
/** Cards sharing one number a carry or a repeat report reads. */
const SAME_NUMBER_READ = 50;

/**
 * The ways one card number is capitalised, for an exact index: as it is, all
 * capitals, none, and the last letters in the other case ("RC-27a" beside
 * "RC-27A": a prefix and a variation letter). At most five; digits have one.
 */
function capitalSpellings(number: string): Set<string> {
  const upper = number.toUpperCase();
  const lower = number.toLowerCase();
  const last = /[a-z]+(?=[^a-z]*$)/i.exec(number);
  const cut = last ? last.index : number.length;
  return new Set([number, upper, lower, upper.slice(0, cut) + lower.slice(cut), lower.slice(0, cut) + upper.slice(cut)]);
}
const SAME_NUMBER_LISTED = 10;

export const SET_GONE = "That set is gone.";
export const NOT_A_SET = "Pick a set.";
export const ROW_NOT_IN_SET = "That row isn't in this set.";
export const CARD_GONE = "That card is gone. Refresh and try again.";
export const CARD_NOT_IN_SET = "That card isn't in this set.";
export const EDIT_FAILED = "That didn't save. Try again.";
/** A swap's target is gone: the card editor's own words for it. */
export const SWAP_TEAM_GONE = "One of the selected teams no longer exists.";
export const SWAP_PLAYER_GONE = "One of the selected players no longer exists.";
export const CHECKLIST_CHANGED = "This checklist changed mid-way. Give it another go.";
export const SEARCH_TEXT_TOO_LONG = `Keep the search text to ${SEARCH_TEXT_MAX} characters or fewer.`;
export const tooManyRows = (count: number) =>
  `This set has ${count} checklists, more than ${ROWS_MAX} a call covers. Name one row.`;

async function requireSet(ctx: ReadCtx, setId: RowId): Promise<void> {
  const set = await ctx.db.get(setId);
  if (!set) throw new ConvexError(SET_GONE);
  if (set.level !== "setName") throw new ConvexError(NOT_A_SET);
}

// ═══════════════════════════════════════════════════════════════════════════
// Reading back
// ═══════════════════════════════════════════════════════════════════════════

const listFiltersValidator = v.object({
  title: v.optional(v.string()),
  name: v.optional(v.string()),
  number: v.optional(v.string()),
  playerId: v.optional(v.id("players")),
  teamId: v.optional(v.id("teams")),
  flag: v.optional(cardFlagValidator),
});
type ListFilters = Infer<typeof listFiltersValidator>;

const listedCardValidator = v.object({
  cardId: v.id("cardChecklist"),
  rowId: v.id("selectorOptions"),
  rowName: v.string(),
  number: v.string(),
  name: v.string(),
  title: v.string(),
  caption: v.union(v.string(), v.null()),
  players: v.array(v.object({ playerId: v.id("players"), name: v.string(), printed: v.string() })),
  teams: v.array(v.object({ teamId: v.id("teams"), name: v.string() })),
  waitingNames: v.array(v.string()),
  noTeam: v.boolean(),
  flags: v.array(v.string()),
  autographFormat: v.union(v.string(), v.null()),
  printRun: v.union(v.number(), v.null()),
  unnumberedPrintRun: v.union(v.number(), v.null()),
  variation: v.union(v.string(), v.null()),
  /** Whether the card is linked on each marketplace. Never the link itself. */
  linked: v.object({ bsc: v.boolean(), sportlots: v.boolean() }),
});
type ListedCard = Infer<typeof listedCardValidator>;

const listPageValidator = v.object({
  cards: v.array(listedCardValidator),
  scanned: v.number(),
  /** `_creationTime` of the last card walked. */
  after: v.union(v.number(), v.null()),
  done: v.boolean(),
});
type ListPage = Infer<typeof listPageValidator>;

/** The names behind a page's ids, each row read once. */
function nameReader(ctx: ReadCtx) {
  const players = new Map<string, string>();
  const teams = new Map<string, string>();
  return {
    players,
    teams,
    async load(card: Pick<Card, "playerIds" | "teamOnCardIds">): Promise<void> {
      for (const id of card.playerIds ?? []) {
        if (players.has(id)) continue;
        const player = await ctx.db.get(id);
        if (player) players.set(id, player.name);
      }
      for (const id of card.teamOnCardIds ?? []) {
        if (teams.has(id)) continue;
        const team = await ctx.db.get(id);
        if (team) teams.set(id, teamFullName(team));
      }
    },
  };
}

function matchesStored(card: Card, filters: ListFilters, tags: AttributeTagMap): boolean {
  if (filters.number !== undefined && !sameNumberButForCapitals(card.cardNumber, filters.number)) {
    return false;
  }
  if (filters.playerId !== undefined && !(card.playerIds ?? []).includes(filters.playerId)) return false;
  if (filters.teamId !== undefined && !(card.teamOnCardIds ?? []).includes(filters.teamId)) return false;
  if (filters.flag !== undefined && !hasAttribute(card.attributes, filters.flag, tags)) return false;
  if (
    filters.title !== undefined &&
    !foldSearchText(card.listingTitle).includes(foldSearchText(filters.title))
  ) {
    return false;
  }
  return true;
}

function listedCard(card: Card, rowName: string, names: CardNames): ListedCard {
  const printed = new Map((card.playerLinks ?? []).map((l) => [l.playerId as string, l.nameOnCard]));
  return {
    cardId: card._id,
    rowId: card.selectorOptionId,
    rowName,
    number: card.cardNumber,
    name: card.cardName,
    title: card.listingTitle,
    caption: card.stickerCaption ?? null,
    players: (card.playerIds ?? []).flatMap((playerId) => {
      const name = names.players.get(playerId);
      return name === undefined ? [] : [{ playerId, name, printed: printed.get(playerId) ?? name }];
    }),
    teams: (card.teamOnCardIds ?? []).flatMap((teamId) => {
      const name = names.teams.get(teamId);
      return name === undefined ? [] : [{ teamId, name }];
    }),
    waitingNames: [...(card.pendingPlayerNames ?? []), ...(card.pendingTeamNames ?? [])],
    noTeam: (card.teamOnCardIds?.length ?? 0) === 0 && card.teamNoneConfirmedAt !== undefined,
    // The unmatched markers are the sync's own, and the checklist shows none.
    flags: (card.attributes ?? []).filter((a) => !a.trim().toUpperCase().startsWith("UNMATCHED-")),
    autographFormat: card.features?.autographed ?? null,
    printRun: card.printRun ?? null,
    unnumberedPrintRun: card.unnumberedPrintRun ?? null,
    variation: card.cardVariation ?? null,
    linked: {
      bsc: Boolean(card.platformData.bsc?.ref),
      sportlots: Boolean(card.platformData.sportlots?.ref),
    },
  };
}

/** One walk of a row's cards, oldest first, from `after`. Internal. */
export const listPage = internalQuery({
  args: {
    setId: v.id("selectorOptions"),
    rowId: v.id("selectorOptions"),
    after: v.union(v.number(), v.null()),
    filters: listFiltersValidator,
    /** Matching cards the caller still has room for. */
    room: v.number(),
  },
  returns: listPageValidator,
  handler: async (ctx, args): Promise<ListPage> => {
    if ((await findSetForSelectorOption(ctx, args.rowId)) !== args.setId) {
      throw new ConvexError(ROW_NOT_IN_SET);
    }
    const row = await ctx.db.get(args.rowId);
    const after = args.after;
    const walked = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) =>
        after === null
          ? q.eq("selectorOptionId", args.rowId)
          : q.eq("selectorOptionId", args.rowId).gt("_creationTime", after),
      )
      .take(CARD_EDIT_LIMITS.listScan);
    const tags = await loadTagMap(ctx);
    const names = nameReader(ctx);
    const cards: ListedCard[] = [];
    let scanned = 0;
    let last = after;
    for (const card of walked) {
      if (cards.length >= args.room) break;
      scanned++;
      last = card._creationTime;
      if (!matchesStored(card, args.filters, tags)) continue;
      await names.load(card);
      if (args.filters.name !== undefined) {
        // The names the checklist's own search reads: the card's, its players', the printed and the waiting.
        const wanted = foldSearchText(args.filters.name);
        const held = cardSearchFields(card as unknown as SearchableCard, {
          playerNames: names.players,
          teamNames: names.teams,
        }).names;
        if (!held.some((name) => foldSearchText(name).includes(wanted))) continue;
      }
      cards.push(listedCard(card, row?.value ?? "", names));
    }
    return {
      cards,
      scanned,
      after: last,
      done: scanned === walked.length && walked.length < CARD_EDIT_LIMITS.listScan,
    };
  },
});

const listResultValidator = v.object({
  ok: v.boolean(),
  message: v.optional(v.string()),
  /** Every card asked about has been walked. */
  complete: v.boolean(),
  /** Pass back with the same filters while not complete. */
  continueCursor: v.union(v.string(), v.null()),
  /** Cards this call walked. */
  scanned: v.number(),
  cards: v.array(listedCardValidator),
});
type ListResult = Infer<typeof listResultValidator>;

/** The card-bearing rows of the set, or the one named. Refuses a row of another set. */
async function rowsAsked(ctx: ActionCtx, setId: RowId, rowId: RowId | undefined): Promise<RowId[]> {
  const leaves = await ctx.runQuery(internal.tidyOpenPass.setLeaves, { setId });
  if (rowId !== undefined) {
    if (!leaves.includes(rowId)) throw new ConvexError(ROW_NOT_IN_SET);
    return [rowId];
  }
  if (leaves.length > ROWS_MAX) throw new ConvexError(tooManyRows(leaves.length));
  return leaves;
}

/**
 * Admin: the built cards of a set (or one row of it), filtered. A filtered read
 * of a big set takes several calls: pass `continueCursor` back until `complete`.
 */
export const list = action({
  args: {
    setId: v.id("selectorOptions"),
    rowId: v.optional(v.id("selectorOptions")),
    /** The listing title contains this, case and accents ignored. */
    title: v.optional(v.string()),
    /** The card's name or a player's name on it contains this, case and accents ignored. */
    name: v.optional(v.string()),
    /** The card number, exactly but for capitals. */
    number: v.optional(v.string()),
    playerId: v.optional(v.id("players")),
    teamId: v.optional(v.id("teams")),
    flag: v.optional(cardFlagValidator),
    limit: v.optional(v.number()),
    cursor: v.optional(v.string()),
  },
  returns: listResultValidator,
  handler: async (ctx, args): Promise<ListResult> => {
    await requireAdmin(ctx);
    const deadline = Date.now() + CARD_EDIT_LIMITS.budgetMs;
    const out: ListResult = {
      ok: true,
      complete: false,
      continueCursor: null,
      scanned: 0,
      cards: [],
    };
    const refused = (message: string): ListResult => ({ ...out, ok: false, message });
    if ((args.title?.length ?? 0) > SEARCH_TEXT_MAX || (args.name?.length ?? 0) > SEARCH_TEXT_MAX) {
      return refused(SEARCH_TEXT_TOO_LONG);
    }
    const title = args.title?.trim();
    const name = args.name?.trim();
    const number = args.number?.trim();
    const filters: ListFilters = {
      ...(title ? { title } : {}),
      ...(name ? { name } : {}),
      ...(number ? { number } : {}),
      ...(args.playerId !== undefined ? { playerId: args.playerId } : {}),
      ...(args.teamId !== undefined ? { teamId: args.teamId } : {}),
      ...(args.flag !== undefined ? { flag: args.flag } : {}),
    };
    const asked = args.limit;
    const limit =
      asked === undefined || !Number.isFinite(asked)
        ? CARD_EDIT_LIMITS.listDefault
        : Math.min(CARD_EDIT_LIMITS.listMax, Math.max(1, Math.floor(asked)));
    const key = inputKey({ setId: args.setId, rowId: args.rowId, ...filters });

    try {
      const rows = await rowsAsked(ctx, args.setId, args.rowId);
      let at = 0;
      let after: number | null = null;
      if (args.cursor !== undefined) {
        const place = readCursor(args.cursor, key);
        at = place && typeof place.r === "string" ? rows.indexOf(place.r as RowId) : -1;
        if (!place || at < 0 || !(place.a === null || typeof place.a === "number")) {
          return refused(CHECKLIST_CHANGED);
        }
        after = place.a as number | null;
      }
      let ran = false;
      while (at < rows.length && out.cards.length < limit && !(ran && Date.now() >= deadline)) {
        const page: ListPage = await ctx.runQuery(internal.cardEdits.listPage, {
          setId: args.setId,
          rowId: rows[at],
          after,
          filters,
          room: limit - out.cards.length,
        });
        ran = true;
        out.scanned += page.scanned;
        out.cards.push(...page.cards);
        if (page.done) {
          at++;
          after = null;
        } else {
          after = page.after;
        }
      }
      if (at >= rows.length) out.complete = true;
      else out.continueCursor = formatCursor(key, { r: rows[at], a: after });
      return out;
    } catch (error) {
      const ours = ownSentenceOf(error);
      if (ours === null) throw error;
      return refused(ours);
    }
  },
});

// ═══════════════════════════════════════════════════════════════════════════
// Correcting
// ═══════════════════════════════════════════════════════════════════════════

/** One card to write: named (or a swap's), or the match of a named card in `carryRowId`. */
const unitValidator = v.object({
  cardId: v.id("cardChecklist"),
  /** Which of `edits`; absent for a swap. */
  edit: v.optional(v.number()),
  carryRowId: v.optional(v.id("selectorOptions")),
});
type Unit = Infer<typeof unitValidator>;

const statusValidator = v.union(
  v.literal("applied"),
  v.literal("alreadySo"),
  v.literal("refused"),
);

const reportedCard = {
  cardId: v.id("cardChecklist"),
  rowName: v.string(),
  number: v.string(),
  reason: v.optional(v.string()),
  changes: v.array(cardChangeValidator),
  title: v.optional(cardTitleChangeValidator),
  caption: v.optional(cardCaptionChangeValidator),
  /** Somebody typed the card's description, so it stayed. */
  descriptionKept: v.optional(v.literal(true)),
  /** The other cards of the row carrying the new number. */
  sameNumberCards: v.optional(v.array(v.id("cardChecklist"))),
  /** The named card this one was matched to. */
  carriedFrom: v.optional(v.id("cardChecklist")),
};

const outcomeValidator = v.object({
  ...reportedCard,
  status: statusValidator,
  /** A card number this write moved, for the repeat report and the re-sort. */
  renumbered: v.optional(
    v.object({
      rowId: v.id("selectorOptions"),
      from: v.string(),
      to: v.string(),
      holders: v.array(v.id("cardChecklist")),
    }),
  ),
});
type Outcome = Infer<typeof outcomeValidator>;

const missValidator = v.object({
  rowId: v.id("selectorOptions"),
  rowName: v.string(),
  number: v.string(),
  several: v.boolean(),
});
type Miss = Infer<typeof missValidator>;

const editPageValidator = v.object({
  cards: v.array(outcomeValidator),
  misses: v.array(missValidator),
});
type EditPage = Infer<typeof editPageValidator>;

const editArgs = {
  setId: v.id("selectorOptions"),
  edits: v.optional(v.array(cardEditValidator)),
  swap: v.optional(cardSwapValidator),
  /** A swap's `replaceTypedTitle`. */
  replaceTypedTitles: v.optional(v.boolean()),
};

type EditEnv = {
  ctx: ReadCtx;
  setId: RowId;
  rows: Map<string, { set: RowId | undefined; name: string }>;
};

async function rowOf(env: EditEnv, rowId: RowId): Promise<{ set: RowId | undefined; name: string }> {
  let row = env.rows.get(rowId);
  if (!row) {
    row = {
      set: await findSetForSelectorOption(env.ctx, rowId),
      name: (await env.ctx.db.get(rowId))?.value ?? "",
    };
    env.rows.set(rowId, row);
  }
  return row;
}

type CarryMatch = { card: Card } | { miss: "none" | "several" };

/**
 * `source`'s one match in `rowId`: the same number (capitals aside), players and
 * variation, and only one such card on EACH side. With none by the card's own facts, a card
 * that already reads as the edit leaves it counts (an earlier call wrote it);
 * it is never written on the strength of the new number.
 */
async function findCarryTarget(
  env: EditEnv,
  source: Card,
  rowId: RowId,
  edit: CardEdit,
  alreadyAs: (card: Card) => Promise<boolean>,
): Promise<CarryMatch> {
  // NEO-1109: a row may carry its checklist's capitals ("12A" beside "12a"), and
  // the index is exact, so each spelling is read. Digits have only one.
  const alike = async (inRow: RowId, number: string, identity: string) => {
    const found = new Map<CardId, Card>();
    for (const spelling of capitalSpellings(number)) {
      const cards = await env.ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option_and_number", (q) =>
          q.eq("selectorOptionId", inRow).eq("cardNumber", spelling),
        )
        .take(SAME_NUMBER_READ);
      for (const card of cards) found.set(card._id, card);
    }
    return [...found.values()].filter((card) => cardIdentity(card) === identity);
  };

  const identity = cardIdentity(source);
  const targets = await alike(rowId, source.cardNumber, identity);
  const twins = await alike(source.selectorOptionId, source.cardNumber, identity);
  if (twins.length > 1 || targets.length > 1) return { miss: "several" };
  if (targets.length === 1) return { card: targets[0] };
  const number =
    edit.set.cardNumber === undefined
      ? source.cardNumber
      : cleanCardNumberForWrite(edit.set.cardNumber);
  const done: Card[] = [];
  for (const card of await alike(rowId, number, cardIdentityAfter(source, edit.set))) {
    if (await alreadyAs(card)) done.push(card);
  }
  if (done.length === 1) return { card: done[0] };
  return { miss: done.length === 0 ? "none" : "several" };
}

async function teamsInWords(ctx: ReadCtx, card: Card): Promise<string> {
  const names: string[] = [];
  for (const id of card.teamOnCardIds ?? []) {
    const team = await ctx.db.get(id);
    if (team) names.push(teamFullName(team));
  }
  return names.length > 0 ? names.join(" and ") : "another team";
}

async function planForEdit(ctx: ReadCtx, card: Card, edit: CardEdit, tags: AttributeTagMap) {
  const from = edit.set.player ? await ctx.db.get(edit.set.player.fromPlayerId) : null;
  return planEdit(card, edit.set, {
    tags,
    teamsLabel: await teamsInWords(ctx, card),
    fromPlayerName: from?.name ?? "That player",
  });
}

/**
 * Marks the players or teams change when one the write put on the card is of
 * another sport than the set. Never refused: the card editor allows it.
 */
async function markOtherSport(
  ctx: ReadCtx,
  setSport: () => Promise<RowId | undefined>,
  before: Card,
  after: Card,
  changes: CardChange[],
): Promise<void> {
  const added = <I extends string>(was: I[] | undefined, now: I[] | undefined) =>
    (now ?? []).filter((id) => !(was ?? []).includes(id));
  for (const change of changes) {
    if (change.field === "teams") {
      for (const id of added(before.teamOnCardIds, after.teamOnCardIds)) {
        const sport = await setSport();
        const team = await ctx.db.get(id);
        if (sport && team && team.sportId !== sport) change.otherSport = true;
      }
    } else if (change.field === "players") {
      for (const id of added(before.playerIds, after.playerIds)) {
        const sport = await setSport();
        const player = await ctx.db.get(id);
        if (sport && player && !(await playerBelongsToSport(ctx, player, sport))) {
          change.otherSport = true;
        }
      }
    }
  }
}

type WriteAs = {
  userId: string;
  rowName: string;
  replaceTypedTitle: boolean;
  /** The call's own name for `replaceTypedTitle`, for a refusal to say. */
  replaceFlag: "replaceTypedTitle" | "replaceTypedTitles";
  tags: AttributeTagMap;
  setSport: () => Promise<RowId | undefined>;
};

/** Writes one planned card through the card editor's writers, and says what moved. */
async function writeCard(ctx: MutationCtx, card: Card, plan: CardPlan, as: WriteAs): Promise<Outcome> {
  const { userId, rowName, replaceTypedTitle } = as;
  const unmoved: Outcome = {
    cardId: card._id,
    rowName,
    number: card.cardNumber,
    status: "alreadySo",
    changes: [],
  };
  const writes = planWrites(plan);
  if (!writes && !replaceTypedTitle) return unmoved;

  // Typed or generated is read off the card BEFORE anything is written.
  const { inputs } = await listingInputsForStoredCard(ctx, card, newStoredCardReadCache());
  const titleTyped = card.listingTitle.trim() !== "" && !isGeneratedTitle(inputs, card.listingTitle);
  const description = card.listingDescription?.trim() ?? "";
  const descriptionTyped = description !== "" && !generatedDescriptionForms(inputs).includes(description);
  if (!writes && !titleTyped) return unmoved;
  if (titleTyped && !replaceTypedTitle && card.listingTitle.trim().length > LISTING_TITLE_MAX) {
    return refusedCard(card._id, rowName, card.cardNumber, typedTitleTooLongRefusal(as.replaceFlag));
  }

  // One save after another, as the card editor makes them: a later one reads
  // what the earlier ones left (who Signed By names, the chips a team card gets).
  if (Object.keys(plan.writes).length > 0) {
    await updateCardImpl(ctx, userId, { id: card._id, ...plan.writes });
  }
  if (plan.autographFormat !== undefined) {
    await setCardFeatureImpl(ctx, {
      cardChecklistId: card._id,
      key: "autographed",
      value: plan.autographFormat,
    });
  }
  let attributes: string[] | undefined;
  if (plan.chipOps) {
    const now = (await ctx.db.get(card._id))?.attributes ?? [];
    const next = applyChipOps(now, plan.chipOps, as.tags);
    if (!sameList(next, now)) attributes = next;
  }
  // The rebuild, last. The players go with it again because that write is the
  // one that drops a cameo who is now the card's own player.
  const { playerIds, playerNamesOnCard } = plan.writes;
  await updateCardImpl(ctx, userId, {
    id: card._id,
    ...(attributes ? { attributes } : {}),
    ...(playerIds ? { playerIds, ...(playerNamesOnCard ? { playerNamesOnCard } : {}) } : {}),
    regenerateListing: true,
    // A field the call sets is kept as sent: this is how typed text stays.
    ...(titleTyped && !replaceTypedTitle ? { listingTitle: card.listingTitle } : {}),
    ...(descriptionTyped ? { listingDescription: card.listingDescription } : {}),
  });

  const after = await ctx.db.get(card._id);
  if (!after) throw new ConvexError(CARD_GONE);
  const renumbered = after.cardNumber !== card.cardNumber;
  // A new number is a new eBay "Card Number" even when the title doesn't move.
  if (renumbered && after.listingTitle === card.listingTitle) {
    await queueRetitledCardLater(ctx, card._id);
  }
  const names = nameReader(ctx);
  await names.load(card);
  await names.load(after);
  const changes = cardChanges(card, after, names);
  await markOtherSport(ctx, as.setSport, card, after, changes);

  return {
    cardId: card._id,
    rowName,
    number: after.cardNumber,
    status: "applied",
    changes,
    title: {
      before: card.listingTitle,
      after: after.listingTitle,
      typed: titleTyped,
      kept: titleTyped && !replaceTypedTitle,
    },
    ...(after.stickerCaption !== card.stickerCaption
      ? { caption: { before: card.stickerCaption ?? null, after: after.stickerCaption ?? null } }
      : {}),
    ...(descriptionTyped ? { descriptionKept: true as const } : {}),
    ...(renumbered
      ? {
          renumbered: {
            rowId: card.selectorOptionId,
            from: card.cardNumber,
            to: after.cardNumber,
            holders: (
              await ctx.db
                .query("cardChecklist")
                .withIndex("by_selector_option_and_number", (q) =>
                  q.eq("selectorOptionId", card.selectorOptionId).eq("cardNumber", after.cardNumber),
                )
                .take(SAME_NUMBER_LISTED + 1)
            )
              .map((other) => other._id)
              .filter((id) => id !== card._id),
          },
        }
      : {}),
  };
}

function refusedCard(cardId: CardId, rowName: string, number: string, reason: string): Outcome {
  return { cardId, rowName, number, status: "refused", reason, changes: [] };
}

/**
 * One page of card writes, in one transaction. A write the card editor refuses
 * rolls the whole page back and the action asks for its cards one at a time, so
 * a card is never left half written. A dry run throws
 * `ConvexError({dryRunResult})` after the work, which rolls every write and
 * scheduled call back (`tidyAnswers.applyAnswerPage`'s pattern). Internal.
 */
export const editPage = internalMutation({
  args: { ...editArgs, userId: v.string(), dryRun: v.boolean(), units: v.array(unitValidator) },
  returns: editPageValidator,
  handler: async (ctx, args): Promise<EditPage> => {
    await requireSet(ctx, args.setId);
    if (args.units.length > CARD_EDIT_LIMITS.writesPerPage) {
      throw new ConvexError(EDIT_FAILED);
    }
    const env: EditEnv = { ctx, setId: args.setId, rows: new Map() };
    const tags = await loadTagMap(ctx);
    // A card the call names is written by its own edit, never by a carry.
    const named = new Set<string>((args.edits ?? []).flatMap((e) => e.cardIds));
    let sport: Promise<RowId | undefined> | undefined;
    const setSport = () => (sport ??= findSportForSelectorOption(ctx, args.setId));
    const out: EditPage = { cards: [], misses: [] };
    for (const unit of args.units) {
      const edit = unit.edit === undefined ? undefined : args.edits?.[unit.edit];
      let card = await ctx.db.get(unit.cardId);
      // A swap's cards come off the player's links: one gone or elsewhere is no part of it.
      // A carry's named card says so once, on its own unit.
      const reports = edit !== undefined && unit.carryRowId === undefined;
      if (!card) {
        if (reports) out.cards.push(refusedCard(unit.cardId, "", "", CARD_GONE));
        continue;
      }
      if ((await rowOf(env, card.selectorOptionId)).set !== args.setId) {
        if (reports) out.cards.push(refusedCard(unit.cardId, "", "", CARD_NOT_IN_SET));
        continue;
      }

      let carriedFrom: CardId | undefined;
      if (unit.carryRowId !== undefined && edit) {
        const row = await rowOf(env, unit.carryRowId);
        if (row.set !== args.setId) continue;
        const source = card;
        const found = await findCarryTarget(env, source, unit.carryRowId, edit, async (candidate) => {
          const plan = await planForEdit(ctx, candidate, edit, tags);
          return !("refusal" in plan) && !planWrites(plan);
        });
        if ("miss" in found) {
          out.misses.push({
            rowId: unit.carryRowId,
            rowName: row.name,
            number: source.cardNumber,
            several: found.miss === "several",
          });
          continue;
        }
        if (named.has(found.card._id)) continue;
        carriedFrom = source._id;
        card = found.card;
      }

      const rowName = (await rowOf(env, card.selectorOptionId)).name;
      const carried = carriedFrom === undefined ? {} : { carriedFrom };
      let plan: CardPlan;
      let replaceTypedTitle: boolean;
      if (args.swap) {
        if (args.swap.rowId !== undefined && card.selectorOptionId !== args.swap.rowId) continue;
        const swapped = planSwap(card, args.swap);
        if (!swapped) continue;
        plan = swapped;
        replaceTypedTitle = args.replaceTypedTitles === true;
      } else if (edit) {
        const planned = await planForEdit(ctx, card, edit, tags);
        const refusal =
          "refusal" in planned
            ? planned.refusal
            : planned.conflicts.length > 0 && edit.overwrite !== true
              ? overwriteRefusal(planned.conflicts)
              : null;
        if (refusal !== null || "refusal" in planned) {
          out.cards.push({
            ...refusedCard(card._id, rowName, card.cardNumber, refusal ?? EDIT_FAILED),
            ...carried,
          });
          continue;
        }
        plan = planned;
        replaceTypedTitle = edit.replaceTypedTitle === true;
      } else {
        continue;
      }
      const outcome = await writeCard(ctx, card, plan, {
        userId: args.userId,
        rowName,
        replaceTypedTitle,
        replaceFlag: args.swap ? "replaceTypedTitles" : "replaceTypedTitle",
        tags,
        setSport,
      });
      out.cards.push({ ...outcome, ...carried });
    }
    if (args.dryRun) throw new ConvexError({ dryRunResult: out });
    return out;
  },
});

/** Point reads kept for one query: many cards share rows, and a variant type's row is large. */
function keptRows(ctx: QueryCtx) {
  const seen = new Map<RowId, Doc<"selectorOptions"> | null>();
  const get = async (id: RowId) => {
    let row = seen.get(id);
    if (row === undefined) {
      row = await ctx.db.get(id);
      seen.set(id, row);
    }
    return row;
  };
  return { db: { get } };
}

/** For each named card of `edits`, the row its correction is carried from, if it is. Internal. */
export const editPlan = internalQuery({
  args: { setId: v.id("selectorOptions"), edits: v.array(cardEditValidator) },
  returns: v.array(
    v.object({
      cardId: v.id("cardChecklist"),
      edit: v.number(),
      sourceRowId: v.optional(v.id("selectorOptions")),
    }),
  ),
  handler: async (ctx, args) => {
    await requireSet(ctx, args.setId);
    const rows = keptRows(ctx);
    const sets = new Map<RowId, RowId | undefined>();
    const out: Array<{ cardId: CardId; edit: number; sourceRowId?: RowId }> = [];
    for (const [index, edit] of args.edits.entries()) {
      for (const cardId of edit.cardIds) {
        let sourceRowId: RowId | undefined;
        const card = edit.carryToParallels ? await ctx.db.get(cardId) : null;
        if (card) {
          const rowId = card.selectorOptionId;
          if (!sets.has(rowId)) sets.set(rowId, await findSetForSelectorOption(rows, rowId));
          if (sets.get(rowId) === args.setId) sourceRowId = rowId;
        }
        out.push({ cardId, edit: index, ...(sourceRowId ? { sourceRowId } : {}) });
      }
    }
    return out;
  },
});

/**
 * The rows that COULD be built from each source row, without asking which are:
 * the rows under an insert, the rows under each Parallel type when the source is
 * the Base, and the rows under a Parallel type that picked the source. Never
 * fewer than `resolveBuildSource` would name; `carryPage` asks it about each.
 * Internal.
 */
export const carryCandidates = internalQuery({
  args: { setId: v.id("selectorOptions"), sourceRowIds: v.array(v.id("selectorOptions")) },
  returns: v.array(
    v.object({
      sourceRowId: v.id("selectorOptions"),
      rowIds: v.array(v.id("selectorOptions")),
    }),
  ),
  handler: async (ctx, args) => {
    const rows = keptRows(ctx);
    let types: Array<Doc<"selectorOptions">> | undefined;
    const out: Array<{ sourceRowId: RowId; rowIds: RowId[] }> = [];
    for (const sourceRowId of args.sourceRowIds) {
      const source = await rows.db.get(sourceRowId);
      const under: RowId[] = [];
      if (source?.level === "insert") {
        under.push(...(source.children ?? []));
        const type = source.parentId ? await rows.db.get(source.parentId) : null;
        if (type?.level === "variantType" && type.parallelSourceId === source._id) {
          under.push(...(type.children ?? []));
        }
      } else if (source?.level === "variantType" && variantTypeKind(source) === "base") {
        types ??= await ctx.db
          .query("selectorOptions")
          .withIndex("by_level_and_parent", (q) =>
            q.eq("level", "variantType").eq("parentId", args.setId),
          )
          .take(MAX_VARIANT_TYPES_PER_SET);
        for (const type of types) {
          if (variantTypeKind(type) === "parallel") under.push(...(type.children ?? []));
        }
      }
      const rowIds = [...new Set(under)].filter((id) => id !== sourceRowId);
      if (rowIds.length > 0) out.push({ sourceRowId, rowIds });
    }
    return out;
  },
});

/** Which of a page of candidate rows are built from `sourceRowId`. Internal. */
export const carryPage = internalQuery({
  args: { sourceRowId: v.id("selectorOptions"), rowIds: v.array(v.id("selectorOptions")) },
  returns: v.array(v.id("selectorOptions")),
  handler: async (ctx, args) => {
    const built: RowId[] = [];
    for (const rowId of args.rowIds) {
      const row = await ctx.db.get(rowId);
      if (!row) continue;
      const resolution = await resolveBuildSource(ctx, row);
      if (resolution.status === "ok" && resolution.source._id === args.sourceRowId) built.push(rowId);
    }
    return built;
  },
});

/** One page of the swapped player's cards, kept to the set (and the row). Internal. */
export const swapPage = internalQuery({
  args: {
    setId: v.id("selectorOptions"),
    swap: cardSwapValidator,
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.object({
    cardIds: v.array(v.id("cardChecklist")),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    await requireSet(ctx, args.setId);
    // A gone target refuses the whole swap here, not each card as it is reached.
    if (args.swap.kind === "team") {
      if (!(await ctx.db.get(args.swap.toTeamId))) throw new ConvexError(SWAP_TEAM_GONE);
    } else if (!(await ctx.db.get(args.swap.toPlayerId))) {
      throw new ConvexError(SWAP_PLAYER_GONE);
    }
    const env: EditEnv = { ctx, setId: args.setId, rows: new Map() };
    const rowId = args.swap.rowId;
    if (rowId !== undefined && (await rowOf(env, rowId)).set !== args.setId) {
      throw new ConvexError(ROW_NOT_IN_SET);
    }
    const playerId = args.swap.kind === "team" ? args.swap.playerId : args.swap.fromPlayerId;
    const page = await pageCardPlayerLinksForPlayer(ctx, playerId, args.cursor, CARD_EDIT_LIMITS.swapLinks);
    const cardIds: CardId[] = [];
    for (const cardId of new Set(page.cardIds)) {
      const card = await ctx.db.get(cardId);
      if (!card) continue;
      if (rowId !== undefined && card.selectorOptionId !== rowId) continue;
      if ((await rowOf(env, card.selectorOptionId)).set !== args.setId) continue;
      cardIds.push(cardId);
    }
    return { cardIds, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});

/** Which card a unit that could not be written was about. Internal. */
export const unitLabel = internalQuery({
  args: { setId: v.id("selectorOptions"), unit: unitValidator, edits: v.optional(v.array(cardEditValidator)) },
  returns: v.object({
    cardId: v.id("cardChecklist"),
    rowName: v.string(),
    number: v.string(),
    carriedFrom: v.optional(v.id("cardChecklist")),
  }),
  handler: async (ctx, args) => {
    const env: EditEnv = { ctx, setId: args.setId, rows: new Map() };
    const blank = { cardId: args.unit.cardId, rowName: "", number: "" };
    const source = await ctx.db.get(args.unit.cardId);
    if (!source || (await rowOf(env, source.selectorOptionId)).set !== args.setId) return blank;
    let card = source;
    const edit = args.unit.edit === undefined ? undefined : args.edits?.[args.unit.edit];
    if (args.unit.carryRowId !== undefined && edit) {
      const tags = await loadTagMap(ctx);
      const found = await findCarryTarget(env, source, args.unit.carryRowId, edit, async (candidate) => {
        const plan = await planForEdit(ctx, candidate, edit, tags);
        return !("refusal" in plan) && !planWrites(plan);
      });
      if ("card" in found) card = found.card;
    }
    return {
      cardId: card._id,
      rowName: (await rowOf(env, card.selectorOptionId)).name,
      number: card.cardNumber,
      ...(card._id === source._id ? {} : { carriedFrom: source._id }),
    };
  },
});

const editResultValidator = v.object({
  ok: v.boolean(),
  message: v.optional(v.string()),
  dryRun: v.boolean(),
  /** Every card asked about has been through. */
  complete: v.boolean(),
  /** Pass back with the same input while not complete. */
  continueCursor: v.union(v.string(), v.null()),
  /** This call's counts. */
  counts: v.object({
    applied: v.number(),
    alreadySo: v.number(),
    refused: v.number(),
    typedTitleKept: v.number(),
    /** Applied cards with a change marked `otherSport`, listed or not. Absent: none. */
    otherSport: v.optional(v.number()),
  }),
  /**
   * Every refused card, the first `appliedListed` applied ones, and the first
   * `otherSportListed` applied ones marked `otherSport`. Marked cards come first.
   */
  cards: v.array(
    v.object({ ...reportedCard, status: v.union(v.literal("applied"), v.literal("refused")) }),
  ),
  /** Applied cards counted but not listed. */
  cardsMore: v.number(),
  /** Rows a carry found no single match in, with the card numbers left behind. */
  notCarried: v.array(
    v.object({
      rowId: v.id("selectorOptions"),
      rowName: v.string(),
      none: v.array(v.string()),
      several: v.array(v.string()),
    }),
  ),
});
type EditResult = Infer<typeof editResultValidator>;

type EditInput = {
  setId: RowId;
  edits?: CardEdit[];
  swap?: CardSwap;
  replaceTypedTitles?: boolean;
};

/** What a call gathers as its pages land. */
function gatherer(out: EditResult) {
  const renumbered: Array<{ cardId: CardId; rowId: RowId; from: string; to: string }> = [];
  const repeats: Array<{ cardId: CardId; holders: CardId[]; rowId: RowId; to: string }> = [];
  const missed = new Map<string, EditResult["notCarried"][number]>();
  let appliedListed = 0;
  let otherSportListed = 0;
  const marked = (card: { changes: CardChange[] }) => card.changes.some((c) => c.otherSport);
  const add = (outcome: Outcome) => {
    const { renumbered: moved, status, ...card } = outcome;
    if (moved) {
      renumbered.push({ cardId: card.cardId, rowId: moved.rowId, from: moved.from, to: moved.to });
      repeats.push({ cardId: card.cardId, holders: moved.holders, rowId: moved.rowId, to: moved.to });
    }
    if (status === "alreadySo") {
      out.counts.alreadySo++;
    } else if (status === "refused") {
      out.counts.refused++;
      out.cards.push({ ...card, status });
    } else {
      out.counts.applied++;
      if (card.title?.kept) out.counts.typedTitleKept++;
      const otherSport = marked(card);
      if (otherSport) out.counts.otherSport = (out.counts.otherSport ?? 0) + 1;
      // A card of another sport is to be checked: the others never crowd it out.
      const room = otherSport
        ? otherSportListed < CARD_EDIT_LIMITS.otherSportListed
        : appliedListed < CARD_EDIT_LIMITS.appliedListed;
      if (room) {
        if (otherSport) otherSportListed++;
        else appliedListed++;
        out.cards.push({ ...card, status });
      } else {
        out.cardsMore++;
      }
    }
  };
  const miss = (m: Miss) => {
    let row = missed.get(m.rowId);
    if (!row) {
      row = { rowId: m.rowId, rowName: m.rowName, none: [], several: [] };
      missed.set(m.rowId, row);
      out.notCarried.push(row);
    }
    (m.several ? row.several : row.none).push(m.number);
  };
  /** For every answer that carries cards, a call refused part way included. */
  const listMarkedFirst = () => {
    out.cards.sort((a, b) => Number(marked(b)) - Number(marked(a)));
  };
  /**
   * The repeat report, worked out over the whole call: each page sees only what
   * is stored, and a dry run's earlier pages are rolled back.
   */
  const finish = () => {
    for (const repeat of repeats) {
      const holders = new Set<CardId>(repeat.holders);
      for (const other of renumbered) {
        if (other.rowId !== repeat.rowId) continue;
        if (other.to === repeat.to) holders.add(other.cardId);
        else if (other.from === repeat.to) holders.delete(other.cardId);
      }
      holders.delete(repeat.cardId);
      const listed = out.cards.find((c) => c.cardId === repeat.cardId);
      if (listed && holders.size > 0) {
        listed.sameNumberCards = [...holders].sort().slice(0, SAME_NUMBER_LISTED);
      }
    }
    listMarkedFirst();
  };
  return { add, miss, finish, listMarkedFirst, touchedRows: () => [...new Set(renumbered.map((r) => r.rowId))] };
}

type Gatherer = ReturnType<typeof gatherer>;

/** `editPage`, asked again one card at a time when a page fails. */
async function runUnits(
  ctx: ActionCtx,
  call: EditInput & { userId: string; dryRun: boolean },
  units: Unit[],
  gathered: Gatherer,
): Promise<void> {
  let page: EditPage;
  try {
    page = await ctx.runMutation(internal.cardEdits.editPage, { ...call, units });
  } catch (error) {
    const data = error instanceof ConvexError ? (error.data as { dryRunResult?: EditPage } | string) : undefined;
    if (typeof data === "object" && data?.dryRunResult) {
      page = data.dryRunResult;
    } else if (units.length > 1) {
      for (const unit of units) await runUnits(ctx, call, [unit], gathered);
      return;
    } else {
      const label = await ctx.runQuery(internal.cardEdits.unitLabel, {
        setId: call.setId,
        unit: units[0],
        ...(call.edits ? { edits: call.edits } : {}),
      });
      // Our own sentence, or ours in its place: never the error's text.
      const ours = ownSentenceOf(error);
      gathered.add({ ...label, status: "refused", reason: ours ?? EDIT_FAILED, changes: [] });
      if (ours === null) {
        console.warn(
          JSON.stringify({ msg: "card_edit_card_failed", setId: call.setId, cardId: label.cardId, userId: call.userId }),
        );
      }
      return;
    }
  }
  for (const outcome of page.cards) gathered.add(outcome);
  for (const m of page.misses) gathered.miss(m);
}

const pagesOf = <T>(items: readonly T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size));
  return out;
};

/** The rows built from each source row, resolved a page at a time. */
async function carryTargets(
  ctx: ActionCtx,
  setId: RowId,
  sourceRowIds: RowId[],
): Promise<Map<RowId, RowId[]>> {
  const out = new Map<RowId, RowId[]>();
  if (sourceRowIds.length === 0) return out;
  const candidates: Array<{ sourceRowId: RowId; rowIds: RowId[] }> = await ctx.runQuery(
    internal.cardEdits.carryCandidates,
    { setId, sourceRowIds },
  );
  for (const { sourceRowId, rowIds } of candidates) {
    const built: RowId[] = [];
    for (const page of pagesOf(rowIds, CARD_EDIT_LIMITS.carryRows)) {
      const found: RowId[] = await ctx.runQuery(internal.cardEdits.carryPage, {
        sourceRowId,
        rowIds: page,
      });
      built.push(...found);
    }
    out.set(sourceRowId, built);
  }
  return out;
}

/**
 * Admin: correct built cards. Exactly one of `edits` or `swap`. `dryRun` writes
 * nothing and answers what the apply would. Call again with `continueCursor`
 * and the same input until `complete`. A refusal is `ok: false`, or a card's
 * `reason`, in our own words.
 */
export const edit = action({
  args: { ...editArgs, dryRun: v.boolean(), cursor: v.optional(v.string()) },
  returns: editResultValidator,
  handler: async (ctx, args): Promise<EditResult> => {
    const userId = await requireAdmin(ctx);
    const deadline = Date.now() + CARD_EDIT_LIMITS.budgetMs;
    const out: EditResult = {
      ok: true,
      dryRun: args.dryRun,
      complete: false,
      continueCursor: null,
      counts: { applied: 0, alreadySo: 0, refused: 0, typedTitleKept: 0 },
      cards: [],
      cardsMore: 0,
      notCarried: [],
    };
    const refused = (message: string): EditResult => ({ ...out, ok: false, message });
    const problem = editInputProblem(args);
    if (problem !== null) return refused(problem);

    const input: EditInput = {
      setId: args.setId,
      ...(args.edits ? { edits: args.edits } : {}),
      ...(args.swap ? { swap: args.swap } : {}),
      ...(args.replaceTypedTitles !== undefined ? { replaceTypedTitles: args.replaceTypedTitles } : {}),
    };
    const call = { ...input, userId, dryRun: args.dryRun };
    const key = inputKey({ ...input, dryRun: args.dryRun });
    let place: Record<string, unknown> | null = null;
    if (args.cursor !== undefined) {
      place = readCursor(args.cursor, key);
      if (!place) return refused(CHECKLIST_CHANGED);
    }

    const gathered = gatherer(out);
    let ran = false;
    const outOfTime = () => ran && Date.now() >= deadline;
    try {
      if (args.edits) {
        const plan = await ctx.runQuery(internal.cardEdits.editPlan, {
          setId: args.setId,
          edits: args.edits,
        });
        const targets = await carryTargets(ctx, args.setId, [
          ...new Set(plan.flatMap((p) => (p.sourceRowId ? [p.sourceRowId] : []))),
        ]);
        // The rows built from a card's row come first, the card itself last: a call
        // that stops part way still finds them by the number the card still holds.
        const units: Unit[] = plan.flatMap((p) => [
          ...((p.sourceRowId && targets.get(p.sourceRowId)) || []).map((carryRowId) => ({
            cardId: p.cardId,
            edit: p.edit,
            carryRowId,
          })),
          { cardId: p.cardId, edit: p.edit },
        ]);
        let at = 0;
        if (place) {
          if (place.n !== units.length || typeof place.at !== "number" || !Number.isInteger(place.at) || place.at < 0) {
            return refused(CHECKLIST_CHANGED);
          }
          at = place.at;
        }
        for (const page of pagesOf(units.slice(at), CARD_EDIT_LIMITS.writesPerPage)) {
          if (outOfTime()) break;
          ran = true;
          await runUnits(ctx, call, page, gathered);
          at += page.length;
        }
        if (at >= units.length) out.complete = true;
        else out.continueCursor = formatCursor(key, { at, n: units.length });
      } else if (args.swap) {
        let cursor: string | null = null;
        if (place) {
          if (typeof place.c !== "string") return refused(CHECKLIST_CHANGED);
          cursor = place.c;
        }
        for (;;) {
          if (outOfTime()) {
            out.continueCursor = formatCursor(key, { c: cursor });
            break;
          }
          const links: { cardIds: CardId[]; isDone: boolean; continueCursor: string } =
            await ctx.runQuery(internal.cardEdits.swapPage, { setId: args.setId, swap: args.swap, cursor });
          ran = true;
          const units: Unit[] = links.cardIds.map((cardId) => ({ cardId }));
          for (const page of pagesOf(units, CARD_EDIT_LIMITS.writesPerPage)) {
            await runUnits(ctx, call, page, gathered);
          }
          if (links.isDone) {
            out.complete = true;
            break;
          }
          cursor = links.continueCursor;
        }
      }
    } catch (error) {
      const ours = ownSentenceOf(error);
      if (ours === null) throw error;
      gathered.listMarkedFirst();
      return refused(ours);
    } finally {
      // A number that moved leaves its row's order stale: once per row, whatever happened after.
      if (!args.dryRun) {
        for (const selectorOptionId of gathered.touchedRows()) {
          await ctx.scheduler.runAfter(0, internal.selectorOptions.restampCardChecklistSortOrdersBatch, {
            selectorOptionId,
            from: 0,
            pagesLeft: RESTAMP_MAX_PAGES,
          });
        }
      }
    }
    gathered.finish();
    console.log(
      JSON.stringify({
        msg: "card_edit",
        setId: args.setId,
        kind: args.swap ? "swap" : "edits",
        dryRun: args.dryRun,
        complete: out.complete,
        ...out.counts,
        userId,
      }),
    );
    return out;
  },
});
