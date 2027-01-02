/**
 * NEO-358 — what the generator WOULD title a STORED card today.
 *
 * The body of `selectorOptions.previewListingTitle` (Regenerate), extracted
 * unchanged so the NEO-358 backfill filled a missing `listingTitle` with
 * exactly the title Regenerate would offer the operator. That backfill ran
 * and was retired in NEO-363; Regenerate is the one title caller now.
 *
 * NEO-535: the input half (`listingInputsForStoredCard`) is its own export,
 * so the description backfill (`backfillListingDescriptions`) feeds
 * `generateListingDescription` exactly the inputs Regenerate's title is built
 * from. It takes an optional per-page lookup cache, so a page of one
 * variant's cards walks the ancestor chain once and reads each player and
 * team once.
 *
 * Read-only. Players and teams are deduped and bounded before any read
 * (`MAX_CARD_PLAYERS` / `MAX_CARD_TEAMS`, what the write paths enforce); a
 * dangling id is skipped rather than failing; a hand-added card's still
 * pending names are the fallback, as `addCustomCard` uses them.
 *
 * NEO-528 — a caller that asks about many cards (a bulk page, a parallel
 * build page) passes one `StoredCardReadCache`, so the ancestor chain is
 * walked once per checklist and each player or team is read once per page,
 * not once per card. A card's cameos are read here too (Jason, at the
 * NEO-528 + NEO-535 merge): the title names them while it has room, the
 * first meaningful thing it drops, and the description states them.
 */

import type { QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  assessListingTitle,
  generateListingDescription,
  earlierBuildInputs,
  type ListingCardInputs,
  type ListingTeamSplit,
  type ListingTitleAssessment,
} from "./features/generateListing";
import { listingInputsForCard } from "./features/listingInputs";
import { MAX_CARD_PLAYERS, MAX_CARD_TEAMS } from "./features/cardAttention";
import { cardSubjectName } from "../lib/cards/unnamed-card";
import { teamFullName } from "../lib/teams/team-name";
import { titleSplitOfTeam, type LeagueCollegeCache } from "./lib/teamTitleSplit";
// From listingShortName.ts, not selectorOptions.ts: the cameo writer
// (cardSecondaryPlayers.ts) imports this module, players.ts imports the
// writer, and a static path back into selectorOptions.ts would close an
// import cycle that leaves its validators undefined at load. (NEO-535 had
// moved it here for the same reason; NEO-528's home in listingShortName.ts
// is the one kept.)
import { findAncestorLabels } from "./listingShortName";
import {
  newAttributeTagReadCache,
  tagMapForAttributes,
  type AttributeTagReadCache,
} from "./lib/attributeTagStore";
import type { AttributeTagMap } from "./lib/attributeTags";
import {
  captionWordRows,
  captionWordsFromRows,
  newCaptionWordRowsCache,
  shortCaptionNames,
  type CardCaptionPlayer,
  type CaptionWordReadCtx,
  type CaptionWordRowsCache,
} from "./lib/captionWordStore";
import type { CaptionWords } from "./lib/stickerCaption";

export type StoredCardInputs = ListingCardInputs & {
  playerNames: string[];
  teamNames: string[];
};

export type StoredCardTitle = ListingTitleAssessment & {
  inputs: StoredCardInputs;
};

type ChainLabels = Awaited<ReturnType<typeof findAncestorLabels>>;

/**
 * NEO-535 — all a stored card's inputs are read through: `get` by id, nothing
 * else. Narrowed from the whole `db` so a caller can hand in a reader that
 * shows some rows as they were (`cardDescriptionRefresh`'s rename overlay).
 */
export type StoredCardReader = Pick<QueryCtx["db"], "get">;
type ReadCtx = { db: StoredCardReader };

/**
 * Reads one page of title or description work shares (NEO-528, NEO-535): a
 * bulk page, a parallel build page, one backfill page. Keyed by id; `null`
 * is "read, and gone", so a dangling id is not read twice either. Never
 * shared across transactions: a later page must see later data.
 */
export type StoredCardReadCache = {
  /**
   * `findAncestorLabels` of a card's checklist row, by that row's id, and
   * whether the row itself was found (NEO-535: a gone row reads no set,
   * sport or chain facts, and `listingInputsForStoredCard` says so).
   */
  chain: Map<string, { found: boolean; labels: ChainLabels }>;
  /** A player's NB name, by id. */
  players: Map<string, string | null>;
  /** A team's full name (`teamFullName`), by id. */
  teams: Map<string, string | null>;
  /**
   * NEO-606 — a team's Location / Name split, by id, set wherever `teams` is
   * (`null`: no id, or no location to give up). Whoever fills `teams` fills
   * this beside it, from the same read.
   */
  teamSplits: Map<string, ListingTeamSplit | null>;
  /**
   * NEO-711 — a league's level, by league id: a team's split says `college`
   * or `highSchool` (keep the school, drop the mascot) off its league row,
   * read once per league per cache.
   */
  leagueCollege: LeagueCollegeCache;
  /**
   * NEO-743 / NEO-915 — the card-tag vocabulary, read once per cache and only
   * for a card that carries a chip the code does not name (`tagMapForAttributes`;
   * the card-type chips are tags now, so a card with one reads it).
   */
  attributeTags: AttributeTagReadCache;
  /**
   * NEO-856 — the caption word table, read once per cache for the first card
   * whose caption is built (`captionWordsForStoredCard`).
   */
  captionWords: CaptionWordRowsCache;
};

export function newStoredCardReadCache(): StoredCardReadCache {
  return {
    chain: new Map(),
    players: new Map(),
    teams: new Map(),
    teamSplits: new Map(),
    leagueCollege: new Map(),
    attributeTags: newAttributeTagReadCache(),
    captionWords: newCaptionWordRowsCache(),
  };
}

/**
 * NEO-856 — the words a stored card's caption is built with: the table's
 * abbreviations and droppable words, and the short caption names of the card's
 * own players (read off each player record by id, named as the card's inputs
 * name them: the NB name and the printed one). The table is read once per
 * `cache`; a player is read once per `cache`, and not at all when
 * `listingInputsForStoredCard` already read them through the same cache.
 * `ctx` must be able to `query`: the table is always read.
 */
export async function captionWordsForStoredCard(
  ctx: ReadCtx & CaptionWordReadCtx,
  card: Pick<Doc<"cardChecklist">, "playerIds" | "playerLinks">,
  cache: StoredCardReadCache = newStoredCardReadCache(),
): Promise<CaptionWords> {
  const rows = await captionWordRows(ctx, cache.captionWords);
  const players: CardCaptionPlayer[] = [];
  const ids = [...new Set(card.playerIds ?? [])].slice(0, MAX_CARD_PLAYERS);
  // Every player of the card is read, so a name two of them share is seen
  // (`captionWordsFromRows`).
  for (const id of ids) {
    const name = await playerNameFor(ctx, id, cache);
    // Read with the name above; read here only when the name was put in the
    // cache by a caller that knew it already.
    const short = (await shortCaptionNames(ctx, [id], cache.captionWords)).get(id as string);
    const printed = (card.playerLinks ?? []).filter((l) => l.playerId === id).map((l) => l.nameOnCard);
    players.push({
      playerId: id as string,
      names: name === null ? printed : [name, ...printed],
      short,
    });
  }
  return captionWordsFromRows(rows, players);
}

/** A player's NB name, or null for an id that no longer resolves. */
export async function playerNameFor(
  ctx: ReadCtx,
  id: Id<"players">,
  cache?: StoredCardReadCache,
): Promise<string | null> {
  const key = id as string;
  if (cache?.players.has(key)) return cache.players.get(key) ?? null;
  const player = await ctx.db.get(id);
  const name = player?.name ?? null;
  cache?.players.set(key, name);
  // NEO-856 — the caption's short name rides on the same read.
  cache?.captionWords.shortNames.set(key, player?.shortCaptionName);
  return name;
}

/** A team's full name, and its split when its row has a location (NEO-606). */
export async function teamNameFor(
  ctx: ReadCtx,
  id: Id<"teams">,
  cache?: StoredCardReadCache,
): Promise<string | null> {
  const key = id as string;
  if (cache?.teams.has(key)) return cache.teams.get(key) ?? null;
  const team = await ctx.db.get(id);
  // NEO-236: full name, matching what the commit path stores on the card.
  const name = team ? teamFullName(team) : null;
  cache?.teams.set(key, name);
  // NEO-711 — with `college` off the team's league (`titleSplitOfTeam`).
  if (cache) {
    const split = team ? await titleSplitOfTeam(ctx, team, cache.leagueCollege) : undefined;
    cache.teamSplits.set(key, split ?? null);
  }
  return name;
}

async function chainLabelsFor(
  ctx: ReadCtx,
  selectorOptionId: Id<"selectorOptions">,
  cache?: StoredCardReadCache,
): Promise<{ found: boolean; labels: ChainLabels }> {
  const key = selectorOptionId as string;
  const hit = cache?.chain.get(key);
  if (hit) return hit;
  const parentNode = await ctx.db.get(selectorOptionId);
  const chain = {
    found: parentNode !== null,
    labels: await findAncestorLabels(ctx, parentNode),
  };
  cache?.chain.set(key, chain);
  return chain;
}

/**
 * NEO-528 — what the generator WOULD write as a stored card's description,
 * given the names of the people also pictured on it (in stored order).
 * Compared against the stored `listingDescription` to tell a generated one
 * (refreshed when the card changes) from one a person typed (kept).
 */
export async function descriptionForStoredCard(
  ctx: ReadCtx,
  card: Doc<"cardChecklist">,
  cameoNames: ReadonlyArray<string>,
  cache?: StoredCardReadCache,
): Promise<string> {
  const { inputs } = await listingInputsForStoredCard(ctx, card, cache);
  return generateListingDescription(inputs, { cameoNames });
}

/**
 * The listing inputs a STORED card resolves to today, and what failed to
 * resolve: `unresolved.players` / `unresolved.teams` / `unresolved.cameos`
 * count dangling ids (the pending-name fallback may still have filled the
 * player and team names), `unresolved.parent`
 * says the card's own row is gone, so no set, sport or chain facts were read.
 * A caller that writes from these inputs decides what an unresolved card
 * means for it; the title preview ignores it, as it always has.
 */
export async function listingInputsForStoredCard(
  ctx: ReadCtx,
  card: Doc<"cardChecklist">,
  cache: StoredCardReadCache = newStoredCardReadCache(),
  /**
   * NEO-743 — read the card as it stood under a DIFFERENT vocabulary (the
   * retitle page reads a card "as it was" before a save changed a token's
   * meaning). Absent: the stored vocabulary, as every other caller reads it.
   */
  opts?: { attributeTags: AttributeTagMap },
): Promise<{
  inputs: StoredCardInputs;
  unresolved: { players: number; teams: number; cameos: number; parent: boolean };
}> {
  // Deduped and BOUNDED before any read, exactly as `teamOnCardIds` is
  // below. NEO-101 originally bounded this with a LOCAL constant of its own
  // (12) because `updateCard.playerIds` was written unvalidated and this
  // query was the only thing standing between one card id and an unbounded
  // sequential `ctx.db.get` walk. NEO-246 routed that write through
  // `resolvePlayerIdsForWrite`, so the stopgap is gone and the bound here is
  // `MAX_CARD_PLAYERS` — the same number the write path enforces. A row that
  // went through the supported path can therefore never be truncated by it;
  // the cap remains for rows written before that validation landed, or by a
  // future caller that skips it. Deduping still earns its keep for the same
  // rows: a repeat must not be read twice, or printed twice.
  const previewPlayerIds = [...new Set(card.playerIds ?? [])].slice(
    0,
    MAX_CARD_PLAYERS,
  );
  const resolvedPlayerNames: string[] = [];
  let danglingPlayers = 0;
  for (const playerId of previewPlayerIds) {
    const name = await playerNameFor(ctx, playerId, cache);
    // A dangling id is a data problem, not a reason to fail a preview —
    // skip it and let the chips show what actually resolved.
    if (name !== null) resolvedPlayerNames.push(name);
    else danglingPlayers += 1;
  }
  const playerNames =
    resolvedPlayerNames.length > 0
      ? resolvedPlayerNames
      : (card.pendingPlayerNames ?? []);

  // Teams get the same treatment as players — deduped and BOUNDED before any
  // read. The bound here is `MAX_CARD_TEAMS`, which is what `updateCard`
  // already enforces on the write path, so a row that went through the
  // supported path can never be truncated by it; the cap exists for rows
  // written before that validation landed, or by a future caller that skips
  // it.
  const previewTeamIds = [...new Set(card.teamOnCardIds ?? [])].slice(
    0,
    MAX_CARD_TEAMS,
  );
  const resolvedTeamNames: string[] = [];
  const teamSplits: ListingTeamSplit[] = [];
  let danglingTeams = 0;
  for (const teamId of previewTeamIds) {
    const name = await teamNameFor(ctx, teamId, cache);
    if (name !== null) {
      resolvedTeamNames.push(name);
      const split = cache.teamSplits.get(teamId as string);
      if (split) teamSplits.push(split);
    } else danglingTeams += 1;
  }
  // Same fallback as `playerNames`: a hand-added card carries the names the
  // operator typed until a sync resolves them into `teams` rows, and those
  // are the operator's answer.
  const teamNames =
    resolvedTeamNames.length > 0
      ? resolvedTeamNames
      : (card.pendingTeamNames ?? []).slice(0, MAX_CARD_TEAMS);

  // NEO-528 — the people also pictured, in stored order, deduped and bounded
  // like the players (the writer caps the list at `MAX_CARD_PLAYERS`). The
  // title names them while it has room; the description on its own line.
  const cameoIds = [...new Set(card.secondaryPlayerIds ?? [])].slice(0, MAX_CARD_PLAYERS);
  const cameoNames: string[] = [];
  let danglingCameos = 0;
  for (const id of cameoIds) {
    const name = await playerNameFor(ctx, id, cache);
    if (name !== null) cameoNames.push(name);
    else danglingCameos += 1;
  }

  const features: Record<string, string> = card.features ?? {};
  const chain = await chainLabelsFor(ctx, card.selectorOptionId, cache);
  const {
    setName: setNameValue,
    sport: sportValue,
    manufacturerBrandUnknown,
    ...chainFacts
  } = chain.labels;

  // NEO-335 — the insert branch's own mapping (`listingInputsForCard`), fed
  // the STORED row's `features` as the merged snapshot, rather than a
  // hand-kept mirror of it. Same fields as before — year/manufacturer/
  // parallel/autograph/short print off `features`, the card's own RC/relic/
  // print run/verbatim variation, the set name, the NEO-272 brand ROLE and
  // the sport — plus the chain's insert role, parallel leaf and short name,
  // so Regenerate and the TitleFixer read the short name an operator set.
  const inputs: ListingCardInputs = listingInputsForCard(
    {
      cardNumber: card.cardNumber,
      // NEO-693 — the chips are the one record of the card's traits (RC, RELIC,
      // SP/SSP, AU ...): a card with only an SP or AU chip titles with SP / AUTO.
      attributes: card.attributes,
      printRun: card.printRun,
      // NEO-714 — a print run that is not serial numbered; never /N.
      unnumberedPrintRun: card.unnumberedPrintRun,
      cardVariation: card.cardVariation,
      variationOfCardId: card.variationOfCardId,
      cardError: card.cardError,
      // NEO-773 — the card's own Notes end its description.
      notes: card.notes,
    },
    {
      sportValue: sportValue ?? "",
      setNameValue,
      manufacturerBrandUnknown,
      ...chainFacts,
      // NEO-743 — the card-tag vocabulary, for a card with a chip the code
      // does not name; every title and description writer that reads a stored
      // card comes through here, so they all read the one map.
      attributeTags:
        opts?.attributeTags ??
        (await tagMapForAttributes(ctx, card.attributes, cache.attributeTags)),
    },
    // NEO-606 — only the teams that resolved to rows can be split; a typed
    // name (`pendingTeamNames`) has no row to read a location off.
    { playerNames, teamNames, teamSplits, cameoNames },
    features,
  );

  // NEO-645, NEO-742 — a card's own name is in its title whenever it has one
  // (Jason, 2026-11-23), in the place the player names would take. The
  // generator places it; this hands it over.
  const subjectName = cardSubjectName({ cardName: card.cardName }) ?? "";
  // NEO-742 — the names the card printed for its players: a card name made of
  // them ("Doc Gooden" on Dwight Gooden) is people, so its parts take the cuts.
  const printedPlayerNames = (card.playerLinks ?? []).map((l) => l.nameOnCard);
  return {
    inputs: {
      ...inputs,
      playerNames,
      teamNames,
      ...(subjectName ? { subjectName } : {}),
      ...(printedPlayerNames.length > 0 ? { printedPlayerNames } : {}),
    },
    unresolved: {
      players: danglingPlayers,
      teams: danglingTeams,
      cameos: danglingCameos,
      parent: !chain.found,
    },
  };
}

export async function titleForStoredCard(
  ctx: ReadCtx,
  card: Doc<"cardChecklist">,
  cache?: StoredCardReadCache,
): Promise<StoredCardTitle> {
  const { inputs } = await listingInputsForStoredCard(ctx, card, cache);
  return { ...assessListingTitle(inputs), inputs };
}

/**
 * NEO-693 (Q4: existing text is never rewritten) — every text the builder
 * would have written for `inputs`: today's and the ones it wrote before
 * NEO-693, before NEO-742, before NEO-743 and, NEO-915, as production read the
 * chips before a tag had a chip (`earlierBuildInputs`). A stored title or
 * description that equals any is
 * still the builder's own, so the write paths that refresh generated text
 * (a rename, a player link, a cameo, a team removal, a new set name) keep
 * refreshing a card written before the chips became the record, rather than
 * mistaking it for hand-typed text.
 *
 * `titles`: today's first. `descriptions`: for each build, with the cameo line
 * (`cameoNames`, else the inputs' own) and without it (a card described before
 * NEO-528 carries none), today's first. No duplicates.
 */
export function generatedTextForms(
  inputs: ListingCardInputs,
  options: { cameoNames?: ReadonlyArray<string> } = {},
): { titles: string[]; descriptions: string[] } {
  const builds = [inputs, ...earlierBuildInputs(inputs)];
  return {
    titles: [...new Set(builds.map((b) => assessListingTitle(b).title))],
    descriptions: descriptionFormsOf(builds, options),
  };
}

/** The description of every build, with and without the cameo line, no duplicates. */
function descriptionFormsOf(
  builds: ReadonlyArray<ListingCardInputs>,
  options: { cameoNames?: ReadonlyArray<string> },
): string[] {
  const withCameos = options.cameoNames === undefined ? {} : { cameoNames: options.cameoNames };
  return [
    ...new Set(
      builds.flatMap((b) => [
        generateListingDescription(b, withCameos),
        generateListingDescription(b, { cameoNames: [] }),
      ]),
    ),
  ];
}

/**
 * NEO-992 — `generatedTextForms(inputs, options).descriptions` without building
 * any title. A title costs far more to build than a description, and a writer
 * that walks many cards spends Convex's per-mutation time on titles it throws
 * away.
 */
export function generatedDescriptionForms(
  inputs: ListingCardInputs,
  options: { cameoNames?: ReadonlyArray<string> } = {},
): string[] {
  return descriptionFormsOf([inputs, ...earlierBuildInputs(inputs)], options);
}

/**
 * NEO-992 — `generatedTextForms(inputs).titles.includes(stored)`, building
 * today's title first and the older ones only when it does not match.
 */
export function isGeneratedTitle(inputs: ListingCardInputs, stored: string): boolean {
  if (assessListingTitle(inputs).title === stored) return true;
  return earlierBuildInputs(inputs).some((b) => assessListingTitle(b).title === stored);
}
