/**
 * NEO-726 — merge a duplicate player into the one to keep.
 *
 * Jason, 2026-12-03: "There is only one Enrique Bradfield Jr., but we've created
 * 2 … its really one player that had all of those stints. He was born in 2001 so
 * that is the right record, but all the cards are associated with his 2002
 * record." The operator picks the row to keep; the other row's cards, stints,
 * aliases, sports and external ids move to it; the kept row's value wins where
 * both hold one; the merged-away row is deleted. What the kept row ends up
 * holding is `lib/playerMergePlan.ts`; this module reads, previews, and writes.
 *
 * ## Two public calls
 *
 *  - `mergePreview({ keepId, mergeId })` reads both rows and answers what would
 *    happen, writing nothing. Its `fingerprint` names the facts it was made
 *    from.
 *  - `mergeStep({ keepId, mergeId, fingerprint, phase, cursor })` does one
 *    bounded page of the work and says where the client goes next. The client
 *    drives it (`cardPlayersBulk.runBulkPage`'s pattern): a card page is far
 *    more than one transaction can hold, so the merge is a loop of short ones.
 *    Every step recomputes the fingerprint and refuses ("changed since you
 *    opened this") when either row moved, so a preview is never confirmed
 *    against facts that are no longer there. Every step is idempotent and a
 *    rerun resumes: the card and cameo steps always read the merged-away
 *    player's FIRST page of index rows, because each row they handle leaves
 *    the index.
 *
 * ## Phases, in order
 *
 *   cards     the card's `playerIds` and `playerLinks` swap the id in place (one
 *             literal; NEO-254 pin), `nameOnCard` never touched; a repeat of the
 *             kept player is dropped, first wins; a cameo that is now the card's
 *             player is dropped; the description follows only when it is still
 *             the builder's (NEO-535 rule), the title is left as is (a rename
 *             leaves it too); the "Player on every card" defaults on the card's
 *             chain are rewritten. All while BOTH rows still exist, because the
 *             description is judged against the merged-away name.
 *   cameos    the card's cameos swap, through the one cameo writer.
 *   binders   smart-binder rules naming the merged-away player.
 *   questions the merged-away player's open MLB questions go; another question
 *             that lists them as a candidate lists the kept player.
 *   finish    one transaction: re-checks no card still links the merged-away
 *             player (else hands back to `cards`), merges the facts onto the
 *             kept row, deletes the merged-away row and its alias and sport
 *             index rows. A finish that finds the merged-away row gone and the
 *             kept row present answers `merged` (a retry of a lost reply).
 *
 * Admin only. Ids only in the log line.
 */
import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import {
  BULK_PAGE,
  cardPlayerDefaultsChain,
  newSelectorRowCache,
  replaceDefaultPlayer,
  type SelectorRowCache,
} from "./cardPlayersBulk";
import { replacePlayerInRule, scheduleFits } from "./binderRules";
import { cardPlayerLinkPage, syncCardPlayerLinks } from "./cardPlayerLinks";
import { refreshedListingDescription } from "./cardDescriptionRefresh";
import {
  cameoIdsOf,
  cardSecondaryPlayerLinkPage,
  deleteOrphanCameoLink,
  dropCameosNowPrimary,
  setCardSecondaryPlayers,
  withoutPrimaryCameos,
} from "./cardSecondaryPlayers";
import {
  clearSuggestionsForPlayer,
  raiseBirthYearEdit,
  retargetIdentityCandidatesPage,
} from "./mlbSyncSuggestions";
import { additionalSportIds, syncPlayerAliases, syncPlayerSports } from "./players";
import { schedulePlayerLeagueRecompute } from "./cardLeague";
import { newStoredCardReadCache, type StoredCardReadCache } from "./storedCardTitle";
import { MERGE_PLAYER_CHANGED, planPlayerMerge, type PlayerMergePlan } from "./lib/playerMergePlan";
import { movePlayerSourceIds, sourceIdsOfPlayer } from "./lib/playerSourceIds";
import { movePlayerCaptionWord } from "./lib/captionWordStore";
import { teamFullName } from "../lib/teams/team-name";
import { managingStintLabel } from "../lib/players/managing-stint-label";
import { stintRoleValidator } from "./lib/stintRole";
import type { StintRole } from "../lib/players/stint-role";

/** Cards (and cameo cards) one step moves at most. The read budget decides it: see the note on `BULK_PAGE`. */
export const MERGE_CARD_PAGE = BULK_PAGE;
/** Smart-binder rows one `binders` step reads. */
export const MERGE_BINDER_PAGE = 100;
/** A count past this is shown as "at least this many". */
export const MERGE_COUNT_CAP = 1000;

export const MERGE_PLAYER_MISSING = "Can't find that player anymore. Pick them again.";
export { MERGE_PLAYER_CHANGED };

// ───────────────────────────────────────────────────────────────────────────
// The contract
// ───────────────────────────────────────────────────────────────────────────

const stintViewValidator = v.object({
  teamId: v.id("teams"),
  /** The team's full name ("San Diego Padres"). */
  team: v.string(),
  fromYear: v.union(v.number(), v.null()),
  toYear: v.union(v.number(), v.null()),
  role: v.union(stintRoleValidator, v.null()),
});

const sideValidator = v.object({
  id: v.id("players"),
  name: v.string(),
  /** The home sport's label. */
  sport: v.string(),
  /**
   * NEO-771 — what a managing stint is called on the home sport, read off the
   * sport row (`sportConfig.managingStintLabel`, "Manager" when it has none).
   */
  managingStintLabel: v.string(),
  /** Labels of the sports beside the home one. */
  extraSports: v.array(v.string()),
  birthYear: v.union(v.number(), v.null()),
  birthDate: v.union(v.string(), v.null()),
  /** NEO-792 — country, career years and the player's own league (its name). */
  country: v.union(v.string(), v.null()),
  careerYears: v.union(
    v.object({ from: v.union(v.number(), v.null()), to: v.union(v.number(), v.null()) }),
    v.null(),
  ),
  league: v.union(v.string(), v.null()),
  wikidataId: v.union(v.string(), v.null()),
  /** Whether the row is linked to an MLB player. The id itself never leaves the server. */
  linkedToMlb: v.boolean(),
  isHallOfFame: v.boolean(),
  aliases: v.array(v.string()),
  stints: v.array(stintViewValidator),
  /** Cards that name the player, up to `MERGE_COUNT_CAP`. */
  cardCount: v.number(),
  cardCountCapped: v.boolean(),
  /** Cards that show the player as a cameo, up to `MERGE_COUNT_CAP`. */
  cameoCount: v.number(),
  cameoCountCapped: v.boolean(),
});

const conflictValidator = v.object({ field: v.string(), kept: v.string(), dropped: v.string() });

export const mergePreviewValidator = v.union(
  v.null(),
  v.object({
    keep: sideValidator,
    merge: sideValidator,
    /** The kept player as they will read once the merge lands (id = the kept row's). */
    result: sideValidator,
    /** Fields both rows hold a different value for; the kept row's wins. */
    conflicts: v.array(conflictValidator),
    /** The two read as different players (name key, home sport): a warning, never a refusal. */
    differs: v.object({ names: v.boolean(), sports: v.boolean() }),
    /** Words for the operator when the merge cannot run. */
    refusal: v.optional(v.string()),
    fingerprint: v.string(),
  }),
);

export const mergePhaseValidator = v.union(
  v.literal("cards"),
  v.literal("cameos"),
  v.literal("binders"),
  v.literal("questions"),
  v.literal("finish"),
);
export type MergePhase = typeof mergePhaseValidator.type;

export const mergeStepResultValidator = v.object({
  status: v.union(v.literal("working"), v.literal("merged")),
  /** Where the client goes next; null once merged. */
  next: v.union(v.null(), v.object({ phase: mergePhaseValidator, cursor: v.union(v.string(), v.null()) })),
  /** Rows this step moved (cards, cameo cards, binders or questions, by phase). */
  moved: v.number(),
});

// ───────────────────────────────────────────────────────────────────────────
// Reading both rows
// ───────────────────────────────────────────────────────────────────────────

type Facts = {
  keep: Doc<"players">;
  merge: Doc<"players">;
  plan: PlayerMergePlan;
  keepExtra: Array<Id<"selectorOptions">>;
  mergeExtra: Array<Id<"selectorOptions">>;
  /** NEO-792 — the names of the leagues the two rows (and so the result) can hold. */
  leagueNames: Map<string, string>;
};

async function readFacts(
  ctx: Pick<QueryCtx, "db">,
  keep: Doc<"players">,
  merge: Doc<"players">,
): Promise<Facts> {
  const keepExtra = await additionalSportIds(ctx as QueryCtx, keep._id);
  const mergeExtra = await additionalSportIds(ctx as QueryCtx, merge._id);
  // NEO-771: the outside-source ids, so two different ones in a slot refuse.
  const sourceIds = {
    keep: await sourceIdsOfPlayer(ctx as QueryCtx, keep._id),
    merge: await sourceIdsOfPlayer(ctx as QueryCtx, merge._id),
  };
  const leagueNames = new Map<string, string>();
  // And their sports: a merge never moves a league out of the kept row's sport.
  const leagueSportIds = new Map<string, string>();
  for (const id of [keep.leagueId, merge.leagueId]) {
    if (id === undefined || leagueNames.has(id)) continue;
    const league = await ctx.db.get(id);
    if (league) {
      leagueNames.set(id, league.name);
      leagueSportIds.set(id, league.sportId);
    }
  }
  return {
    keep,
    merge,
    keepExtra,
    mergeExtra,
    leagueNames,
    plan: planPlayerMerge(keep, merge, keepExtra, mergeExtra, sourceIds, leagueNames, leagueSportIds),
  };
}

async function labelOf(
  ctx: Pick<QueryCtx, "db">,
  cache: Map<string, string>,
  id: Id<"selectorOptions"> | Id<"teams">,
  team: boolean,
): Promise<string> {
  const key = id as string;
  const held = cache.get(key);
  if (held !== undefined) return held;
  const row = await ctx.db.get(id as Id<"selectorOptions">);
  const label = row
    ? team
      ? teamFullName(row as unknown as { name: string; location?: string })
      : row.value
    : "";
  cache.set(key, label);
  return label;
}

type LinkIds = { cardIds: Array<Id<"cardChecklist">>; cameoIds: Array<Id<"cardChecklist">> };

/** The card ids of up to `MERGE_COUNT_CAP + 1` index rows each, so a count can say "capped". */
async function linkIdsOf(ctx: Pick<QueryCtx, "db">, playerId: Id<"players">): Promise<LinkIds> {
  const cards = await cardPlayerLinkPage(ctx, playerId, null, MERGE_COUNT_CAP + 1);
  const cameos = await cardSecondaryPlayerLinkPage(ctx, playerId, null, MERGE_COUNT_CAP + 1);
  return {
    cardIds: cards.map((row) => row.cardChecklistId),
    cameoIds: cameos.map((row) => row.cardChecklistId),
  };
}

type Counts = {
  cardCount: number;
  cardCountCapped: boolean;
  cameoCount: number;
  cameoCountCapped: boolean;
};

function countOf(links: LinkIds): Counts {
  return {
    cardCount: Math.min(links.cardIds.length, MERGE_COUNT_CAP),
    cardCountCapped: links.cardIds.length > MERGE_COUNT_CAP,
    cameoCount: Math.min(links.cameoIds.length, MERGE_COUNT_CAP),
    cameoCountCapped: links.cameoIds.length > MERGE_COUNT_CAP,
  };
}

/**
 * The combined count: distinct cards, since a card that carries both players
 * ends up with the kept one once. A side that was cut at the cap makes the
 * union a lower bound, so the count is capped too.
 */
function unionCountOf(keep: LinkIds, merge: LinkIds): Counts {
  const distinct = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) => new Set([...a, ...b]).size;
  const cut = (ids: ReadonlyArray<string>) => ids.length > MERGE_COUNT_CAP;
  const cards = distinct(keep.cardIds, merge.cardIds);
  const cameos = distinct(keep.cameoIds, merge.cameoIds);
  return {
    cardCount: Math.min(cards, MERGE_COUNT_CAP),
    cardCountCapped: cut(keep.cardIds) || cut(merge.cardIds) || cards > MERGE_COUNT_CAP,
    cameoCount: Math.min(cameos, MERGE_COUNT_CAP),
    cameoCountCapped: cut(keep.cameoIds) || cut(merge.cameoIds) || cameos > MERGE_COUNT_CAP,
  };
}

export const mergePreview = query({
  args: { keepId: v.id("players"), mergeId: v.id("players") },
  returns: mergePreviewValidator,
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    if (args.keepId === args.mergeId) return null;
    const keep = await ctx.db.get(args.keepId);
    const merge = await ctx.db.get(args.mergeId);
    if (!keep || !merge) return null;
    const facts = await readFacts(ctx, keep, merge);
    const { plan } = facts;

    const sports = new Map<string, string>();
    const teams = new Map<string, string>();
    const stintsOf = async (list: ReadonlyArray<{ teamId: Id<"teams">; fromYear?: number; toYear?: number; role?: StintRole }>) => {
      const out: Array<typeof stintViewValidator.type> = [];
      for (const s of list) {
        out.push({
          teamId: s.teamId,
          team: await labelOf(ctx, teams, s.teamId, true),
          fromYear: s.fromYear ?? null,
          toYear: s.toYear ?? null,
          role: s.role ?? null,
        });
      }
      return out;
    };
    const stintLabels = new Map<string, string>();
    const stintLabelOf = async (id: Id<"selectorOptions">) => {
      const held = stintLabels.get(id);
      if (held !== undefined) return held;
      const label = managingStintLabel(await ctx.db.get(id));
      stintLabels.set(id, label);
      return label;
    };
    const sportsOf = async (ids: ReadonlyArray<Id<"selectorOptions">>) => {
      const out: string[] = [];
      for (const id of ids) out.push(await labelOf(ctx, sports, id, false));
      return out;
    };

    const careerYearsView = (c: { from?: number; to?: number } | undefined) =>
      c === undefined ? null : { from: c.from ?? null, to: c.to ?? null };
    const leagueNameOf = (id: Id<"leagues"> | undefined) =>
      id === undefined ? null : (facts.leagueNames.get(id) ?? null);

    const keepLinks = await linkIdsOf(ctx, keep._id);
    const mergeLinks = await linkIdsOf(ctx, merge._id);
    const sideOf = async (
      row: Doc<"players">,
      extra: ReadonlyArray<Id<"selectorOptions">>,
      links: LinkIds,
    ): Promise<typeof sideValidator.type> => ({
      id: row._id,
      name: row.name,
      sport: await labelOf(ctx, sports, row.sportId, false),
      managingStintLabel: await stintLabelOf(row.sportId),
      extraSports: await sportsOf(extra),
      birthYear: row.birthYear ?? null,
      birthDate: row.birthDate ?? null,
      country: row.country ?? null,
      careerYears: careerYearsView(row.careerYears),
      league: leagueNameOf(row.leagueId),
      wikidataId: row.externalIds?.wikidataId ?? null,
      linkedToMlb: row.externalIds?.mlbamId !== undefined,
      isHallOfFame: row.isHallOfFame === true,
      aliases: row.aliases ?? [],
      stints: await stintsOf(row.teamYears ?? []),
      ...countOf(links),
    });

    const keepSide = await sideOf(keep, facts.keepExtra, keepLinks);
    const mergeSide = await sideOf(merge, facts.mergeExtra, mergeLinks);
    const result: typeof sideValidator.type = {
      id: keep._id,
      name: keep.name,
      sport: keepSide.sport,
      managingStintLabel: keepSide.managingStintLabel,
      extraSports: await sportsOf(plan.result.extraSportIds),
      birthYear: plan.result.birthYear ?? null,
      birthDate: plan.result.birthDate ?? null,
      country: plan.result.country ?? null,
      careerYears: careerYearsView(plan.result.careerYears),
      league: leagueNameOf(plan.result.leagueId),
      wikidataId: plan.result.wikidataId ?? null,
      linkedToMlb: plan.result.mlbamId !== undefined,
      isHallOfFame: plan.result.isHallOfFame === true,
      aliases: plan.result.aliases,
      stints: await stintsOf(plan.result.teamYears),
      ...unionCountOf(keepLinks, mergeLinks),
    };
    return {
      keep: keepSide,
      merge: mergeSide,
      result,
      conflicts: plan.conflicts,
      differs: plan.differs,
      ...(plan.refusal !== undefined ? { refusal: plan.refusal } : {}),
      fingerprint: plan.fingerprint,
    };
  },
});

// ───────────────────────────────────────────────────────────────────────────
// One card
// ───────────────────────────────────────────────────────────────────────────

/** `ids` with `from` swapped for `to` in place; a repeat of `to` is dropped, the first stays. */
function swapId<T extends string>(ids: ReadonlyArray<T>, from: T, to: T): T[] {
  const out: T[] = [];
  for (const id of ids) {
    const next = id === from ? to : id;
    if (!out.includes(next)) out.push(next);
  }
  return out;
}

type CardRow = Doc<"cardChecklist">;

/** What one page shares: reads, and the default rows already rewritten. */
type PageShare = {
  cache: StoredCardReadCache;
  rows: SelectorRowCache;
  rewritten: Set<string>;
};

function newPageShare(): PageShare {
  return { cache: newStoredCardReadCache(), rows: newSelectorRowCache(), rewritten: new Set() };
}

/**
 * D9 — the "Player on every card" defaults on the chain a moved card reads:
 * every row there that stores the merged-away player stores the kept one.
 * A row is rewritten once per page; a later page reads it fresh.
 */
async function rewriteChainDefaults(
  ctx: MutationCtx,
  card: CardRow,
  keepId: Id<"players">,
  mergeId: Id<"players">,
  userId: string,
  share: PageShare,
): Promise<void> {
  const chain = await cardPlayerDefaultsChain(ctx, card.selectorOptionId, share.rows);
  for (const row of chain) {
    if (share.rewritten.has(row._id as string)) continue;
    share.rewritten.add(row._id as string);
    await replaceDefaultPlayer(ctx, row, mergeId, keepId, userId);
  }
}

async function moveCardPlayer(
  ctx: MutationCtx,
  card: CardRow,
  keepId: Id<"players">,
  mergeId: Id<"players">,
  userId: string,
  share: PageShare,
): Promise<boolean> {
  const holds =
    (card.playerIds ?? []).includes(mergeId) || (card.playerLinks ?? []).some((l) => l.playerId === mergeId);
  if (!holds) {
    // A stale index row: the sync below removes it.
    await syncCardPlayerLinks(ctx, card._id, card.playerIds, card.sportId, { repair: true });
    return false;
  }
  const ids = card.playerIds ? swapId(card.playerIds, mergeId, keepId) : undefined;
  let links: CardRow["playerLinks"];
  if (card.playerLinks) {
    links = [];
    for (const link of card.playerLinks) {
      const playerId = link.playerId === mergeId ? keepId : link.playerId;
      if (links.some((l) => l.playerId === playerId)) continue;
      links.push({ playerId, nameOnCard: link.nameOnCard });
    }
  }
  // The description is judged on the card as it will read: its cameos without
  // anyone who is now the card's own player.
  const { listingDescription: _stored, ...next } = withoutPrimaryCameos({ ...card, playerIds: ids, playerLinks: links });
  void _stored;
  const description = await refreshedListingDescription(ctx, card, next, share.cache);
  // NEO-254 — the pair, in one literal, same order.
  await ctx.db.patch(card._id, {
    playerIds: ids,
    playerLinks: links,
    lastUpdated: Date.now(),
    ...(description !== undefined ? { listingDescription: description } : {}),
  });
  await syncCardPlayerLinks(ctx, card._id, ids, card.sportId);
  await dropCameosNowPrimary(ctx, { ...card, playerIds: ids, playerLinks: links }, share.cache);
  await rewriteChainDefaults(ctx, card, keepId, mergeId, userId, share);
  return true;
}

async function moveCardCameo(
  ctx: MutationCtx,
  card: CardRow,
  keepId: Id<"players">,
  mergeId: Id<"players">,
  userId: string,
  share: PageShare,
): Promise<boolean> {
  const cameos = cameoIdsOf(card);
  // The writer strips anyone who is the card's own player, and reconciles the
  // index rows even when the list does not hold the merged-away player.
  await setCardSecondaryPlayers(ctx, card, swapId(cameos, mergeId, keepId), {
    cache: share.cache,
    dropMissing: true,
    description: "ifUntouched",
  });
  if (!cameos.includes(mergeId)) return false;
  await rewriteChainDefaults(ctx, card, keepId, mergeId, userId, share);
  return true;
}

// ───────────────────────────────────────────────────────────────────────────
// The step
// ───────────────────────────────────────────────────────────────────────────

type Next = { phase: MergePhase; cursor: string | null };
type StepOutcome = { next: Next | null; moved: number; merged?: true };

export async function mergeCardsStep(
  ctx: MutationCtx,
  keepId: Id<"players">,
  mergeId: Id<"players">,
  userId: string,
): Promise<StepOutcome> {
  // Every card handled leaves the index, so the first page is always the next.
  const links = await cardPlayerLinkPage(ctx, mergeId, null, MERGE_CARD_PAGE);
  const share = newPageShare();
  let moved = 0;
  for (const link of links) {
    const card = await ctx.db.get(link.cardChecklistId);
    if (!card) {
      // A card that is gone leaves nothing to move; its index row would
      // otherwise hold the loop here for good. The one writer removes it.
      await syncCardPlayerLinks(ctx, link.cardChecklistId, [], undefined);
      continue;
    }
    if (await moveCardPlayer(ctx, card, keepId, mergeId, userId, share)) moved += 1;
  }
  return {
    next: { phase: links.length < MERGE_CARD_PAGE ? "cameos" : "cards", cursor: null },
    moved,
  };
}

export async function mergeCameosStep(
  ctx: MutationCtx,
  keepId: Id<"players">,
  mergeId: Id<"players">,
  userId: string,
): Promise<StepOutcome> {
  const links = await cardSecondaryPlayerLinkPage(ctx, mergeId, null, MERGE_CARD_PAGE);
  const share = newPageShare();
  let moved = 0;
  for (const link of links) {
    const card = await ctx.db.get(link.cardChecklistId);
    if (!card) {
      // The row names a card that is gone (removeCardRow takes both together,
      // so this is residue); it would hold the loop here for good. The owner
      // of the table removes it.
      await deleteOrphanCameoLink(ctx, link._id);
      continue;
    }
    if (await moveCardCameo(ctx, card, keepId, mergeId, userId, share)) moved += 1;
  }
  return {
    next: { phase: links.length < MERGE_CARD_PAGE ? "binders" : "cameos", cursor: null },
    moved,
  };
}

async function bindersStep(
  ctx: MutationCtx,
  keepId: Id<"players">,
  mergeId: Id<"players">,
  cursor: string | null,
): Promise<StepOutcome> {
  const page = await ctx.db.query("collectionContainers").paginate({ cursor, numItems: MERGE_BINDER_PAGE });
  let moved = 0;
  for (const row of page.page) {
    if (!row.rule) continue;
    const rule = replacePlayerInRule(row.rule, mergeId, keepId);
    if (rule === row.rule) continue;
    await ctx.db.patch(row._id, { rule, lastUpdated: Date.now() });
    // As a rule save does: the stored fits are recomputed.
    await scheduleFits(ctx, row.ownerId, row._id);
    moved += 1;
  }
  return {
    next: page.isDone ? { phase: "questions", cursor: null } : { phase: "binders", cursor: page.continueCursor },
    moved,
  };
}

async function questionsStep(
  ctx: MutationCtx,
  keepId: Id<"players">,
  mergeId: Id<"players">,
  cursor: string | null,
): Promise<StepOutcome> {
  let moved = 0;
  if (cursor === null) moved += await clearSuggestionsForPlayer(ctx, mergeId);
  const page = await retargetIdentityCandidatesPage(ctx, mergeId, keepId, cursor);
  moved += page.changed;
  return {
    next: page.isDone ? { phase: "finish", cursor: null } : { phase: "questions", cursor: page.continueCursor },
    moved,
  };
}

/** The facts onto the kept row, then the merged-away row and its index rows gone. One transaction. */
async function finishStep(
  ctx: MutationCtx,
  keep: Doc<"players">,
  merge: Doc<"players">,
  plan: PlayerMergePlan,
): Promise<StepOutcome> {
  // Something still names the merged-away player (a card added since the card
  // steps): hand back, so no card is left pointing at a deleted row.
  const cards = await cardPlayerLinkPage(ctx, merge._id, null, 1);
  const cameos = await cardSecondaryPlayerLinkPage(ctx, merge._id, null, 1);
  if (cards.length > 0) return { next: { phase: "cards", cursor: null }, moved: 0 };
  if (cameos.length > 0) return { next: { phase: "cameos", cursor: null }, moved: 0 };

  // The merged-away row first: it lets go of its MLB id and its index rows.
  await clearSuggestionsForPlayer(ctx, merge._id);
  // Sports first: dropping an extra sport re-syncs aliases from the row's
  // stored list, so the alias clear has to come after it.
  await syncPlayerSports(ctx, merge._id, []);
  await syncPlayerAliases(ctx, { playerId: merge._id, aliases: [] });
  // NEO-771: its outside-source ids move to the kept row (the plan refused a
  // slot both hold differently), so no link is lost and none dangles.
  await movePlayerSourceIds(ctx, merge._id, keep._id);
  // NEO-856: its caption short name moves to the kept row, or goes when that
  // row has one, so no row names a player that is gone.
  await movePlayerCaptionWord(ctx, merge._id, keep._id);
  await ctx.db.delete(merge._id);

  const { result, moved } = plan;
  const externalIds = {
    ...(keep.externalIds ?? {}),
    ...(moved.wikidataId && result.wikidataId !== undefined ? { wikidataId: result.wikidataId } : {}),
    ...(moved.mlbamId && result.mlbamId !== undefined ? { mlbamId: result.mlbamId } : {}),
  };
  await ctx.db.patch(keep._id, {
    ...(moved.birthYear ? { birthYear: result.birthYear } : {}),
    ...(moved.birthDate ? { birthDate: result.birthDate } : {}),
    ...(moved.country ? { country: result.country } : {}),
    ...(moved.careerYears ? { careerYears: result.careerYears } : {}),
    ...(moved.leagueId ? { leagueId: result.leagueId } : {}),
    ...(moved.isHallOfFame ? { isHallOfFame: result.isHallOfFame } : {}),
    ...(moved.wikidataId || moved.mlbamId ? { externalIds } : {}),
    teamYears: result.teamYears.length > 0 ? result.teamYears : undefined,
    aliases: result.aliases.length > 0 ? result.aliases : undefined,
    lastUpdated: Date.now(),
  });
  await syncPlayerSports(ctx, keep._id, result.extraSportIds);
  await syncPlayerAliases(ctx, { playerId: keep._id, aliases: result.aliases });
  // NEO-677 D10 — a moved birth date that contradicts the kept birth year is
  // raised for review, from the live row.
  if (moved.birthDate) await raiseBirthYearEdit(ctx, keep._id);
  // NEO-792 — the cards now on the kept player (the cards phase moved them)
  // follow a league the kept row just gained.
  if (moved.leagueId) await schedulePlayerLeagueRecompute(ctx, keep._id, keep.leagueId);
  return { next: null, moved: 1, merged: true };
}

export const mergeStep = mutation({
  args: {
    keepId: v.id("players"),
    mergeId: v.id("players"),
    fingerprint: v.string(),
    phase: mergePhaseValidator,
    cursor: v.union(v.string(), v.null()),
  },
  returns: mergeStepResultValidator,
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    if (args.keepId === args.mergeId) throw new ConvexError(MERGE_PLAYER_MISSING);
    const keep = await ctx.db.get(args.keepId);
    if (!keep) throw new ConvexError(MERGE_PLAYER_MISSING);
    const merge = await ctx.db.get(args.mergeId);
    if (!merge) {
      // A finish that already landed, asked again.
      if (args.phase === "finish") return { status: "merged" as const, next: null, moved: 0 };
      throw new ConvexError(MERGE_PLAYER_MISSING);
    }
    const { plan } = await readFacts(ctx, keep, merge);
    if (plan.fingerprint !== args.fingerprint) throw new ConvexError(MERGE_PLAYER_CHANGED);
    if (plan.refusal !== undefined) throw new ConvexError(plan.refusal);

    let outcome: StepOutcome;
    switch (args.phase) {
      case "cards":
        outcome = await mergeCardsStep(ctx, keep._id, merge._id, userId);
        break;
      case "cameos":
        outcome = await mergeCameosStep(ctx, keep._id, merge._id, userId);
        break;
      case "binders":
        outcome = await bindersStep(ctx, keep._id, merge._id, args.cursor);
        break;
      case "questions":
        outcome = await questionsStep(ctx, keep._id, merge._id, args.cursor);
        break;
      case "finish":
        outcome = await finishStep(ctx, keep, merge, plan);
        break;
    }
    const status = outcome.merged ? ("merged" as const) : ("working" as const);
    // Ids only.
    console.log(
      JSON.stringify({
        msg: "player_merge_step",
        userId,
        keepId: keep._id,
        mergeId: merge._id,
        phase: args.phase,
        status,
        moved: outcome.moved,
      }),
    );
    return { status, next: outcome.next, moved: outcome.moved };
  },
});
