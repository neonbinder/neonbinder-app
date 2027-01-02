/**
 * NEO-335 — the server half of the wizard's pre-save "Card titles" step.
 *
 * The step titles cards that are not rows yet, in the browser, with the same
 * pure code the insert uses (`features/listingInputs.ts`). What the browser
 * cannot work out for itself is the set's facts and the CANONICAL names behind
 * the printed ones — the title says "Dwight Gooden", not the "Doc Gooden" a
 * card prints. This module assembles that `TitleContext`, once, and
 * `resolveChecklistEntities` hands it back beside the unknown names, so the
 * wizard opens with everything it needs and makes no second round trip.
 *
 * ## The set facts mirror the commit prelude, not `findAncestorLabels`
 *
 * `commitCardChecklistPrelude` is what the insert's titles are actually built
 * from: the leaf's own `features` snapshot, the NEAREST `setName` ancestor's
 * value, that set's parent manufacturer ROLE (NEO-272), the sport row's value,
 * the chain's insert role, parallel leaf and short name (NEO-335,
 * `listingShortName.titleChainFacts`), (NEO-277, in the chunk) the leaf's
 * set-level teams, and (NEO-528 round 3, in the chunk) the leaf's default
 * player ("Player on every card"). `titleSetFacts`
 * reads exactly those, the same way, so a title shown before save is the
 * title written at insert.
 *
 * ## The names come from the resolve gate itself
 *
 * `resolveUnknownsAndStartBatch` already asks, for every printed name, "does
 * this resolve to one NB row?" — it is the gate that decides which names reach
 * the wizard at all. It records the ids it resolved, and this module turns
 * them into names. No second resolution, so the context can never claim a
 * name resolved that the gate sent to the wizard, or the reverse.
 */

import { internalQuery, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { teamDefaultOf } from "./lib/selectorTeams";
import { effectiveSplitSeason } from "./lib/selectorLeagues";
import { teamFullName } from "../lib/teams/team-name";
import {
  listingTeamSplitValidator,
  newLeagueCollegeCache,
  titleSplitOfTeam,
} from "./lib/teamTitleSplit";
import type { TitleContext } from "./features/listingInputs";
import type { ListingTeamSplit } from "./features/generateListing";
import { normalizePlayerName } from "./players";
import { normalizeTeamName } from "./teams";
import { deriveCareerPairs } from "./lib/careerCoverage";
import { COVERAGE_PAIRS_PER_INTERNAL_READ } from "./careerCoverage";
import { titleChainFacts, titleChainFactsFields } from "./listingShortName";
import { effectiveCardPlayerDefaults } from "./cardPlayersBulk";
import { MAX_CHECKLIST_TEAM_TEXTS } from "./checklistCandidates";
import { mapBounded, settleAll } from "./lib/boundedConcurrency";
import { attributeTagEntriesValidator } from "./lib/attributeTagValidators";
import { loadTagMap } from "./lib/attributeTagStore";
import { cardTraits, isCodeAttributeToken } from "./lib/cardAttributes";
import { bornCardAttributes, isTeamCardShape } from "./features/deriveCardFeatures";
import { hasStadiumWords, TEAM_PHOTO_KEYS } from "./features/autoCardChips";
import { teamFormsOfRow } from "./cardAutoChips";
import { entityNameTokens } from "../lib/entities/normalize-name";

/** Player ids read per `playerNamesByIds` call: one transaction's budget. */
export const TITLE_CONTEXT_PLAYER_PAGE = 200;

/** `playerNamesByIds` pages asked at once by `buildTitleContext`. */
const TITLE_CONTEXT_PAGE_CONCURRENCY = 4;

/** NEO-626 — `coverageForPairs` slices asked at once by `buildCareerContext`. */
const CAREER_COVERAGE_CONCURRENCY = 8;

/** Depth cap on the ancestor walk, as the prelude's sibling walks have. */
const MAX_ANCESTOR_DEPTH = 16;

// NEO-711 — `college`: the team's league is a college league, so the title
// keeps its school and gives up its mascot (`lib/teamTitleSplit.ts`).
const teamSplitValidator = listingTeamSplitValidator;

// NEO-923 — a team's names as `autoCardChips` reads them.
const teamFormsValidator = v.object({
  name: v.string(),
  location: v.optional(v.string()),
  aliases: v.optional(v.array(v.string())),
});

const nameMapValidator = v.array(v.object({ printed: v.string(), name: v.string() }));

/** The wire shape of `TitleContext`. */
export const titleContextValidator = v.object({
  sportValue: v.string(),
  setNameValue: v.optional(v.string()),
  manufacturerBrandUnknown: v.optional(v.boolean()),
  inheritedFeatures: v.optional(v.record(v.string(), v.string())),
  // NEO-335 — the insert role, a parallel leaf, the nearest short name.
  ...titleChainFactsFields,
  setTeamNames: v.array(v.string()),
  // NEO-606 — Location / Name of the teams the context names (the set-level
  // ones and every resolved printed team) that have a location; the title
  // matches them to a card's team by whole name.
  teamSplits: v.optional(v.array(teamSplitValidator)),
  // NEO-923 — the same teams' names and aliases, for the chips a name earns.
  teamForms: v.optional(v.array(teamFormsValidator)),
  // NEO-528 round 3 — optional on the wire: an older server sends none.
  setPlayerNames: v.optional(v.array(v.string())),
  setPlayerId: v.optional(v.id("players")),
  // NEO-528 + NEO-535 — the default cameos a new card is born with.
  setCameoNames: v.optional(v.array(v.string())),
  // NEO-743 — the card-tag vocabulary, so the pre-save title says what the
  // insert will (`ListingSetContext.attributeTags`).
  attributeTags: v.optional(attributeTagEntriesValidator),
  players: nameMapValidator,
  teams: nameMapValidator,
});

const setFactsValidator = v.object({
  sportValue: v.string(),
  setNameValue: v.optional(v.string()),
  manufacturerBrandUnknown: v.optional(v.boolean()),
  inheritedFeatures: v.optional(v.record(v.string(), v.string())),
  ...titleChainFactsFields,
  setTeamNames: v.array(v.string()),
  teamSplits: v.optional(v.array(teamSplitValidator)),
  teamForms: v.optional(v.array(teamFormsValidator)),
  setPlayerNames: v.optional(v.array(v.string())),
  setPlayerId: v.optional(v.id("players")),
  // NEO-528 + NEO-535 — the default cameos a new card is born with.
  setCameoNames: v.optional(v.array(v.string())),
  attributeTags: v.optional(attributeTagEntriesValidator),
});

/**
 * The set-level facts a new card's title reads — see the module note for why
 * these mirror `commitCardChecklistPrelude` line for line.
 *
 * Internal: it trusts its arguments. `resolveChecklistEntities` calls it after
 * `requireAdmin` and after proving `sportId` is the leaf's own sport.
 */
export const titleSetFacts = internalQuery({
  args: {
    selectorOptionId: v.id("selectorOptions"),
    sportId: v.id("selectorOptions"),
    /**
     * NEO-606 — the teams the resolve gate resolved. Their Location / Name
     * splits ride back in `teamSplits` beside the set-level ones, in this same
     * read (NEO-592: no round trip of their own).
     */
    resolvedTeamIds: v.optional(v.array(v.id("teams"))),
    /**
     * NEO-743 — some card carries a chip the code table does not know, so the
     * vocabulary is read. Absent or false: no read of `attributeTags` at all
     * (this query is on the checklist gate's hot path).
     */
    needsTags: v.optional(v.boolean()),
  },
  returns: setFactsValidator,
  handler: async (ctx, args) => {
    // The gate resolves at most `MAX_CHECKLIST_TEAM_TEXTS` distinct team
    // names, so no honest caller sends more ids than that.
    if ((args.resolvedTeamIds?.length ?? 0) > MAX_CHECKLIST_TEAM_TEXTS) {
      throw new Error(
        `titleSetFacts: ${args.resolvedTeamIds!.length} resolved team ids exceeds the ${MAX_CHECKLIST_TEAM_TEXTS} the gate resolves`,
      );
    }
    const leaf = await ctx.db.get(args.selectorOptionId);
    const inheritedFeatures =
      leaf?.features && Object.keys(leaf.features).length > 0 ? leaf.features : undefined;

    let setNameNode: Doc<"selectorOptions"> | null =
      leaf?.level === "setName" ? leaf : null;
    // NEO-335 — the rows walked, leaf first up to the setName row, for the
    // title's chain facts; the prelude reads the same rows the same way.
    const titleChain: Array<Doc<"selectorOptions"> | null> = [leaf];
    let cursorId: Id<"selectorOptions"> | undefined = setNameNode ? undefined : leaf?.parentId;
    let depth = 0;
    while (!setNameNode && cursorId && depth < MAX_ANCESTOR_DEPTH) {
      const node: Doc<"selectorOptions"> | null = await ctx.db.get(cursorId);
      if (!node) break;
      titleChain.push(node);
      if (node.level === "setName") setNameNode = node;
      cursorId = node.parentId;
      depth += 1;
    }
    const manufacturerNode = setNameNode?.parentId
      ? await ctx.db.get(setNameNode.parentId)
      : null;
    const manufacturerBrandUnknown =
      manufacturerNode?.level === "manufacturer"
        ? manufacturerNode.metadata?.isBrandUnknown === true
        : undefined;

    const sportRow = await ctx.db.get(args.sportId);

    // NEO-277 — a new card with no team of its own is born with these.
    // NEO-556 — a No Team leaf names none: a stamped card's title carries no
    // team, exactly as a teamless one's does.
    const setTeamNames: string[] = [];
    const setTeamSplits: ListingTeamSplit[] = [];
    // NEO-923 — the same teams' names and aliases, from the same reads.
    const teamForms: NonNullable<TitleContext["teamForms"]> = [];
    const seenForms = new Set<string>();
    const addForms = (team: Doc<"teams">) => {
      if (seenForms.has(team._id)) return;
      seenForms.add(team._id);
      const forms = teamFormsOfRow(team);
      teamForms.push({
        name: forms.name,
        ...(forms.location ? { location: forms.location } : {}),
        ...(forms.aliases ? { aliases: [...forms.aliases] } : {}),
      });
    };
    // NEO-711 — each distinct league read once for its level.
    const leagueCollege = newLeagueCollegeCache();
    const leafDefault = teamDefaultOf(leaf);
    // Not sliced: the chunk reads the whole list, and this must match it.
    for (const teamId of leafDefault.kind === "teams" ? leafDefault.teamIds : []) {
      const team = await ctx.db.get(teamId);
      if (team) {
        addForms(team);
        setTeamNames.push(teamFullName(team));
        const split = await titleSplitOfTeam(ctx, team, leagueCollege);
        if (split) setTeamSplits.push(split);
      }
    }

    // NEO-606 — and the resolved teams', after the set-level ones. A flat
    // list: a card's team finds its split by whole name, so a team named
    // twice is listed once. A team with no location (or gone) adds nothing.
    const resolvedTeams = await mapBounded(args.resolvedTeamIds ?? [], (id) => ctx.db.get(id));
    const seenSplits = new Set(setTeamSplits.map((split) => teamFullName(split)));
    for (const team of resolvedTeams) {
      if (team) addForms(team);
      const split = team ? await titleSplitOfTeam(ctx, team, leagueCollege) : undefined;
      if (!split || seenSplits.has(teamFullName(split))) continue;
      seenSplits.add(teamFullName(split));
      setTeamSplits.push(split);
    }

    // NEO-528 round 3 — "Player on every card": the player a new card with
    // no player of its own (none resolved, no name waiting for review) is
    // born with, by the same lookup the commit chunk makes. The title names
    // them, and (NEO-535 merge) the cameos below, while there is room. The id rides along so the checklist
    // can tell which rows the default covers; nothing writes it from here.
    const setPlayerNames: string[] = [];
    let setPlayerId: Id<"players"> | undefined;
    const setCameoNames: string[] = [];
    if (leaf) {
      const defaults = await effectiveCardPlayerDefaults(ctx, leaf._id, { sportId: args.sportId });
      if (defaults.player) {
        setPlayerNames.push(defaults.player.name);
        setPlayerId = defaults.player._id;
      }
      // NEO-528 + NEO-535 — and the cameos it is born with: the title names
      // them while it has room (the first meaningful thing it drops).
      for (const cameo of defaults.cameos) setCameoNames.push(cameo.name);
    }

    const attributeTags = args.needsTags ? await loadTagMap(ctx) : [];
    return {
      sportValue: sportRow?.value ?? "",
      ...(setNameNode?.value !== undefined ? { setNameValue: setNameNode.value } : {}),
      ...(manufacturerBrandUnknown !== undefined ? { manufacturerBrandUnknown } : {}),
      ...(inheritedFeatures ? { inheritedFeatures } : {}),
      ...titleChainFacts(titleChain),
      // NEO-1099 — off the leaf's effective leagues, as the prelude reads it.
      ...((await effectiveSplitSeason(ctx, args.selectorOptionId, titleChain))
        ? { splitSeason: true }
        : {}),
      setTeamNames,
      ...(setTeamSplits.length > 0 ? { teamSplits: setTeamSplits } : {}),
      ...(teamForms.length > 0 ? { teamForms } : {}),
      setPlayerNames,
      ...(setPlayerId ? { setPlayerId } : {}),
      ...(setCameoNames.length > 0 ? { setCameoNames } : {}),
      // NEO-743 — the one reading of the vocabulary (`attributeTagStore`).
      ...(attributeTags.length > 0 ? { attributeTags } : {}),
    };
  },
});

/**
 * Canonical names for player ids the resolve gate resolved. Bounded per call;
 * the caller pages. A dangling id is skipped — the card will not carry it.
 */
export const playerNamesByIds = internalQuery({
  args: { ids: v.array(v.id("players")) },
  returns: v.array(v.object({ id: v.id("players"), name: v.string() })),
  handler: async (ctx, args) => {
    if (args.ids.length > TITLE_CONTEXT_PLAYER_PAGE) {
      throw new Error(
        `playerNamesByIds: ${args.ids.length} ids exceeds the ${TITLE_CONTEXT_PLAYER_PAGE}-id page`,
      );
    }
    // NEO-592 — independent point reads, issued together (up to 16 to storage
    // per round) rather than one round trip each; input order kept.
    const players = await mapBounded(args.ids, (id) => ctx.db.get(id));
    const out: Array<{ id: Id<"players">; name: string }> = [];
    args.ids.forEach((id, i) => {
      const player = players[i];
      if (player) out.push({ id, name: player.name });
    });
    return out;
  },
});

/**
 * What the resolve gate learned about each printed name, keyed by the SAME
 * normalisation it looked them up under (`normalizePlayerName` /
 * `normalizeTeamName`). Filled by `resolveUnknownsAndStartBatch`.
 */
export type ResolvedNames = {
  playerIdByNorm: Map<string, Id<"players">>;
  teamNameByNorm: Map<string, string>;
  /**
   * The team row behind each `teamNameByNorm` entry (same key, set at the
   * same places). NEO-606 — the context carries the row's Location / Name
   * split; NEO-574 — the career check reads the NB team id.
   */
  teamIdByNorm: Map<string, Id<"teams">>;
  /** NEO-574 — the set's year as the gate found it; absent when the set has none. */
  setYear?: number;
};

export function emptyResolvedNames(): ResolvedNames {
  return { playerIdByNorm: new Map(), teamNameByNorm: new Map(), teamIdByNorm: new Map() };
}

/**
 * NEO-923 — does every player the card prints read as its own name (the same
 * words, or the one a short form of the other: card "Hawks", player "Fukuoka
 * SoftBank Hawks"; card "Team Italy", player "Italy")? A "Team Photo" or
 * "Staff Photo" card names no team in it, so it is always one. Only such a card
 * can earn TC from its name, so only it makes the title read the tag
 * vocabulary for a chip the team rows will decide.
 */
function playersAreOnlyItsName(card: { cardName?: string; players?: string[] }): boolean {
  const own = entityNameTokens(card.cardName ?? "").join(" ");
  if (TEAM_PHOTO_KEYS.has(own)) return true;
  const bare = own.startsWith("team ") ? own.slice("team ".length) : own;
  const reads = (key: string, name: string) =>
    name !== "" && (key === name || key.endsWith(` ${name}`) || name.endsWith(` ${key}`));
  return (card.players ?? []).every((player) => {
    const key = entityNameTokens(player).join(" ");
    return key === "" || key === own || reads(key, own) || reads(key, bare);
  });
}

/**
 * Assemble the `TitleContext` for the confirmed cards: the set facts, then
 * every printed player/team spelling on the cards that the gate resolved,
 * with its canonical name. Spellings are listed verbatim (trimmed) so the
 * browser looks a card's own string up without re-implementing the
 * normaliser.
 */
export async function buildTitleContext(
  ctx: Pick<ActionCtx, "runQuery">,
  args: {
    selectorOptionId: Id<"selectorOptions">;
    sportId: Id<"selectorOptions">;
    cards: ReadonlyArray<{
      cardName?: string;
      players?: string[];
      teams?: string[];
      team?: string;
      attributes?: string[];
      /** The checklist's claimed chips and tags: born as chips, so they need the vocabulary too. */
      claimedChips?: ReadonlyArray<string>;
    }>;
    resolved: ResolvedNames;
  },
): Promise<TitleContext> {
  type SetFacts = Omit<TitleContext, "players" | "teams">;
  const ids = Array.from(new Set(args.resolved.playerIdByNorm.values()));
  const pages: Array<Array<Id<"players">>> = [];
  for (let i = 0; i < ids.length; i += TITLE_CONTEXT_PLAYER_PAGE) {
    pages.push(ids.slice(i, i + TITLE_CONTEXT_PLAYER_PAGE));
  }
  // NEO-592 — the set facts and the player-name pages do not depend on each
  // other, so they are asked together (the pages at most four at once) rather
  // than one after another; every answer is merged in the same order.
  const [facts, namePages] = await settleAll<
    [SetFacts, Array<Array<{ id: Id<"players">; name: string }>>]
  >([
    ctx.runQuery(internal.listingTitleContext.titleSetFacts, {
      selectorOptionId: args.selectorOptionId,
      sportId: args.sportId,
      // NEO-606 — the resolved teams' splits come back with the set facts.
      resolvedTeamIds: Array.from(new Set(args.resolved.teamIdByNorm.values())),
      // NEO-743 / NEO-915 — the vocabulary is read only when a card is born
      // with a chip the code table does not know (the only chips it can speak
      // to): its own, the tags its checklist claims, and the TC a team card is
      // born with (`bornCardAttributes`, the reading `insertCardRow` makes).
      needsTags: args.cards.some((card) =>
        cardTraits({
          attributes: bornCardAttributes({
            attributes: card.attributes,
            claimedChips: card.claimedChips,
            teamCard: isTeamCardShape({
              players: card.players,
              teams: card.teams ?? (card.team ? [card.team] : undefined),
            }),
            // NEO-923 — a stadium's name earns STAD, and a card with no player
            // of its own (but for its own name) may earn TC from the team its
            // name reads as (`autoCardChips`, which needs the team rows the
            // gate has not read yet): both are tags with a chip, so they
            // need the vocabulary.
            autoChips:
              card.cardName !== undefined &&
              (hasStadiumWords(card.cardName) || playersAreOnlyItsName(card))
                ? ["STAD"]
                : undefined,
          }),
        }).other.some((t) => !isCodeAttributeToken(t)),
      ),
    }) as Promise<SetFacts>,
    mapBounded(
      pages,
      (page) => ctx.runQuery(internal.listingTitleContext.playerNamesByIds, { ids: page }),
      TITLE_CONTEXT_PAGE_CONCURRENCY,
    ),
  ]);
  const nameById = new Map<string, string>();
  for (const page of namePages) {
    for (const { id, name } of page) nameById.set(id, name);
  }

  const players = new Map<string, string>();
  const teams = new Map<string, string>();
  for (const card of args.cards) {
    for (const raw of card.players ?? []) {
      const printed = raw.trim();
      if (!printed || players.has(printed)) continue;
      const id = args.resolved.playerIdByNorm.get(normalizePlayerName(printed));
      const name = id ? nameById.get(id) : undefined;
      if (name) players.set(printed, name);
    }
    const printedTeams = (card.teams ?? []).map((t) => t.trim()).filter(Boolean);
    if (printedTeams.length === 0 && card.team?.trim()) printedTeams.push(card.team.trim());
    for (const printed of printedTeams) {
      if (teams.has(printed)) continue;
      const name = args.resolved.teamNameByNorm.get(normalizeTeamName(printed));
      if (name) teams.set(printed, name);
    }
  }

  return {
    ...facts,
    players: Array.from(players, ([printed, name]) => ({ printed, name })),
    teams: Array.from(teams, ([printed, name]) => ({ printed, name })),
  };
}

/** NEO-574 — the wire shape of `CareerContext`. */
export const careerContextValidator = v.object({
  setYear: v.optional(v.number()),
  players: v.array(v.object({ printed: v.string(), playerId: v.id("players") })),
  teams: v.array(v.object({ printed: v.string(), teamId: v.id("teams") })),
  gaps: v.array(
    v.object({ teamId: v.id("teams"), playerIds: v.array(v.id("players")) }),
  ),
});

/**
 * NEO-574 — what the wizard's "career check" step starts from: which printed
 * names the gate resolved to existing players and to NB teams, and which
 * (team, players) the players' careers do not cover as of the set's year.
 */
export type CareerContext = {
  setYear?: number;
  players: Array<{ printed: string; playerId: Id<"players"> }>;
  teams: Array<{ printed: string; teamId: Id<"teams"> }>;
  gaps: Array<{ teamId: Id<"teams">; playerIds: Array<Id<"players">> }>;
};

/**
 * NEO-574 — assemble the `CareerContext` for the confirmed cards, from the
 * gate's own answers (the same `ResolvedNames` the title context reads, so the
 * two can never disagree about which names resolved).
 *
 * `gaps` is computed over EVERY card passed (the gate does not know which
 * already exist as rows) but only for single-player cards whose player and
 * team both resolved: the pairs `deriveCareerPairs` would list for a save that
 * creates every card. The wizard intersects it with its own pairs. Coverage is
 * read through `careerCoverage.coverageForPairs` in slices of
 * `COVERAGE_PAIRS_PER_INTERNAL_READ`, so no transaction reads the whole set.
 * NEO-626: the slices are independent reads, asked together, at most
 * `CAREER_COVERAGE_CONCURRENCY` at a time.
 * With no set year there is nothing to compare against: no gaps.
 */
export async function buildCareerContext(
  ctx: Pick<ActionCtx, "runQuery">,
  args: {
    sportId: Id<"selectorOptions">;
    cards: ReadonlyArray<{
      cardNumber: string;
      players?: string[];
      teams?: string[];
      team?: string;
      teamIds?: ReadonlyArray<Id<"teams">>;
      /** NEO-715: a MANAGER checklist card asks the manager career question. */
      isManager?: boolean;
      checklistConflict?: {
        players?: { marketplace: string[]; checklist: string[] };
        teams?: { marketplace: string[]; checklist: string[] };
      };
    }>;
    resolved: ResolvedNames;
  },
): Promise<CareerContext> {
  const { resolved } = args;
  // A card the operator's publisher checklist disagrees with is settled in the
  // wizard, and EITHER side can become the card. The card as sent carries the
  // marketplace's side; the checklist's side is a second card the operator
  // may choose, and it is checked all the same: a card behaves the same
  // whichever source its names came from (product invariant 6). The settle
  // is the wizard's `applyChecklistChoice`: one side for every part in
  // dispute. A gap on a side nobody picks is harmless (the wizard reads only
  // the pairs of the cards it ends up with).
  const cards = args.cards.flatMap((card) => {
    const conflict = card.checklistConflict;
    if (!conflict || (!conflict.players && !conflict.teams)) return [card];
    const settled = { ...card };
    delete settled.checklistConflict;
    if (conflict.players) settled.players = [...conflict.players.checklist];
    if (conflict.teams) {
      settled.teams = [...conflict.teams.checklist];
      delete settled.team;
    }
    return [card, settled];
  });
  const players = new Map<string, Id<"players">>();
  const teams = new Map<string, Id<"teams">>();
  for (const card of cards) {
    for (const raw of card.players ?? []) {
      const printed = raw.trim();
      if (!printed || players.has(printed)) continue;
      const id = resolved.playerIdByNorm.get(normalizePlayerName(printed));
      if (id) players.set(printed, id);
    }
    const printedTeams = (card.teams ?? []).map((t) => t.trim()).filter(Boolean);
    if (printedTeams.length === 0 && card.team?.trim()) printedTeams.push(card.team.trim());
    for (const printed of printedTeams) {
      if (teams.has(printed)) continue;
      const id = resolved.teamIdByNorm.get(normalizeTeamName(printed));
      if (id) teams.set(printed, id);
    }
  }
  const context: CareerContext = {
    ...(resolved.setYear !== undefined ? { setYear: resolved.setYear } : {}),
    players: Array.from(players, ([printed, playerId]) => ({ printed, playerId })),
    teams: Array.from(teams, ([printed, teamId]) => ({ printed, teamId })),
    gaps: [],
  };
  if (resolved.setYear === undefined) return context;

  const pairsFor = (existingIndexes?: ReadonlySet<number>) =>
    deriveCareerPairs({
      cards,
      ...(existingIndexes ? { existingIndexes } : {}),
      setYear: resolved.setYear,
      playerIdFor: (printed) => players.get(printed),
      teamFor: (printed) => {
        const teamId = teams.get(printed);
        return teamId ? { teamId } : undefined;
      },
    });
  // NEO-715: a card the checklist marks MANAGER asks the manager question (any
  // stint on the team for the year covers it); every other card asks the
  // playing one. Each question is derived over its own cards, by the one rule.
  const managerIndexes = new Set<number>();
  const otherIndexes = new Set<number>();
  cards.forEach((card, i) => (card.isManager === true ? managerIndexes : otherIndexes).add(i));
  const toArgs = (role: "manager" | undefined) => (pair: ReturnType<typeof pairsFor>[number]) =>
    pair.teamId
      ? [
          {
            playerId: pair.playerId as Id<"players">,
            teamId: pair.teamId as Id<"teams">,
            ...(role ? { role } : {}),
          },
        ]
      : [];
  const pairArgs = [
    ...pairsFor(managerIndexes.size > 0 ? managerIndexes : undefined).flatMap(toArgs(undefined)),
    ...(managerIndexes.size > 0 ? pairsFor(otherIndexes).flatMap(toArgs("manager")) : []),
  ];
  const slices: Array<typeof pairArgs> = [];
  for (let i = 0; i < pairArgs.length; i += COVERAGE_PAIRS_PER_INTERNAL_READ) {
    slices.push(pairArgs.slice(i, i + COVERAGE_PAIRS_PER_INTERNAL_READ));
  }
  const setYear = resolved.setYear;
  // `mapBounded` answers in slice order, so the gap lists build in pair order.
  const answered = await mapBounded(
    slices,
    (
      pairs,
    ): Promise<Array<{ playerId: Id<"players">; teamId?: Id<"teams">; covered: boolean }>> =>
      ctx.runQuery(internal.careerCoverage.coverageForPairs, {
        sportId: args.sportId,
        setYear,
        pairs,
      }),
    CAREER_COVERAGE_CONCURRENCY,
  );
  const uncoveredByTeam = new Map<string, Array<Id<"players">>>();
  for (const results of answered) {
    for (const r of results) {
      if (r.covered || !r.teamId) continue;
      const list = uncoveredByTeam.get(r.teamId as string) ?? [];
      if (!list.includes(r.playerId)) list.push(r.playerId);
      uncoveredByTeam.set(r.teamId as string, list);
    }
  }
  context.gaps = Array.from(uncoveredByTeam, ([teamId, playerIds]) => ({
    teamId: teamId as Id<"teams">,
    playerIds,
  }));
  return context;
}
