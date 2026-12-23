/**
 * NEO-358 — the collector's view of the NB catalog: the validators and the
 * read helpers behind `convex/collectionCatalog.ts` and `convex/collection.ts`.
 *
 * ## NB data only, by construction
 *
 * Every shape here is built field by field from NB's own rows. Nothing copies
 * a document wholesale, so no `platformData`, `platformLabels`,
 * `platformFacets`, `primaryPlatformId`, `platformSlotSeq`, `isCustom`,
 * `bscTeamName`, `pendingTeamNames`, `pendingPlayerNames`, `sku`, raw
 * marketplace `attributes` or `autographType` can reach a collector. The
 * `returns` validators below list exactly what leaves, and Convex refuses a
 * return value carrying anything else, so a later edit that spreads a row in
 * here fails loudly rather than leaking quietly.
 *
 * ## Bounded
 *
 * Each helper caches by id within one call (`CatalogReader`), so a page of
 * cards reads each player, team and ancestor row once. The caller bounds how
 * many cards it hydrates.
 */

import { v } from "convex/values";
import type { Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { variantTypeKind, type VariantTypeKind } from "../variantRole";
import { typedDisplayName } from "../variantDisplayName";
import { RULE_FEATURES } from "../../lib/collection/binder-rule";
import { foldNameForCompare } from "../../lib/entities/normalize-name";
import { cardTraits, hasAttribute } from "./cardAttributes";
import {
  newAttributeTagReadCache,
  tagMapForAttributes,
  type AttributeTagReadCache,
} from "./attributeTagStore";
import { cardChips, type AttributeTagMap } from "./attributeTags";

type Ctx = Pick<QueryCtx, "db">;
type Row = Doc<"selectorOptions">;
type CardRow = Doc<"cardChecklist">;

/** Hops the ancestor walk takes before giving up (a `parentId` cycle). */
const MAX_ANCESTOR_DEPTH = 16;

// ───────────────────────────────────────────────────────────────────────────
// Validators
// ───────────────────────────────────────────────────────────────────────────

export const catalogLevelValidator = v.union(
  v.literal("sport"),
  v.literal("year"),
  v.literal("manufacturer"),
  v.literal("setName"),
  v.literal("variantType"),
  v.literal("insert"),
  v.literal("parallel"),
);

export const variantKindValidator = v.union(
  v.literal("base"),
  v.literal("insert"),
  v.literal("parallel"),
  v.null(),
);

/** One row in a path: its id and its NB name. */
export const pathNodeValidator = v.object({
  _id: v.id("selectorOptions"),
  name: v.string(),
});

/**
 * A set and where it sits. `season` is what collectors call the year
 * ("1996-97"): the set's own `features.season`, else the year row's name.
 * An ancestor that cannot be found (an orphaned subtree) is `null`.
 */
export const setRefValidator = v.object({
  _id: v.id("selectorOptions"),
  name: v.string(),
  season: v.string(),
  sport: v.union(pathNodeValidator, v.null()),
  year: v.union(pathNodeValidator, v.null()),
  manufacturer: v.union(pathNodeValidator, v.null()),
  /**
   * NEO-527 (Jason, 2026-11-12: "a user should never see unknown outside of
   * the admin screen") — true when `manufacturer` is the year's brand-unknown
   * row (`metadata.isBrandUnknown`, read by the flag and never by its name).
   * The node stays, because navigation needs its id, but its name is sent
   * blank; every user-facing label leaves it out, as the listing title does
   * (NEO-272).
   */
  manufacturerBrandUnknown: v.optional(v.literal(true)),
});

/**
 * What a set reads as to a collector: its season, then its own name
 * ("2024 Topps Chrome", "1996-97 Upper Deck"). The brand is not added: a
 * set's name already carries it where collectors say it. The one wording for
 * a set on the collection screens, the smart binder rule picker and its
 * summary (NEO-528), so the chip and the "Takes …" line can't disagree.
 */
export function setLabel(set: { season: string; name: string }): string {
  return `${set.season} ${set.name}`.trim();
}

/** What `cardSubject` reads of a card: the hydrated reply and the web's view model both fit. */
export type SubjectCard = {
  players: readonly { name: string }[];
  cardName?: string;
  secondaryPlayers?: readonly { name: string }[];
};

/** "Reggie White", or "A / B" on a multi-player card; "" when none is known. */
export function playerNames(card: { players: readonly { name: string }[] }): string {
  return card.players.map((p) => p.name).join(" / ");
}

/** "Dan Marino", "Dan Marino and Mark Duper", "A, B and C". */
function listedNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function picturedNames(card: SubjectCard): string[] {
  return (card.secondaryPlayers ?? []).map((p) => p.name).filter(Boolean);
}

/**
 * NEO-528 — what a card's line leads with: its players ("Reggie White");
 * on a card with none, its own name ("Dolphins Leaders"); with neither, on a
 * card that pictures someone only as a cameo, "With Dan Marino". "" when
 * nothing is known. For visible lines only: accessible names stay on
 * `cardLabel` / `shortCardName`.
 */
export function cardSubject(card: SubjectCard): string {
  const players = playerNames(card);
  if (players) return players;
  const own = card.cardName?.trim();
  if (own) return own;
  const pictured = picturedNames(card);
  return pictured.length > 0 ? `With ${listedNames(pictured)}` : "";
}

/** `cardSubject` as two cards are compared: folded, spacing collapsed, and the order names are linked in set aside. */
function subjectKey(card: SubjectCard): string {
  const fold = (name: string) => foldNameForCompare(name).replace(/\s+/g, " ").trim();
  const inAnyOrder = (names: readonly string[]) => names.map(fold).sort().join(" / ");
  if (playerNames(card)) return inAnyOrder(card.players.map((p) => p.name));
  const own = card.cardName?.trim();
  if (own) return fold(own);
  const pictured = picturedNames(card);
  return pictured.length > 0 ? `with ${inAnyOrder(pictured)}` : "";
}

/**
 * NEO-946 — the two cards' subjects when they name different ones, else null.
 * Accents, hyphens, case and the order players are linked in don't count.
 */
export function nameMismatch(yours: SubjectCard, theirs: SubjectCard): { yours: string; theirs: string } | null {
  if (subjectKey(yours) === subjectKey(theirs)) return null;
  return { yours: cardSubject(yours), theirs: cardSubject(theirs) };
}

/**
 * The card-bearing row a card hangs off (a variant type such as Base, an
 * insert, or a sub-variant) and the rows above it inside its set.
 *
 * `kind` is the variant TYPE's kind (NEO-334, read from its title): Base,
 * Insert(s) or Parallel(s), else null. `cardCount` is the stored count of
 * every card, `baseCardCount` of the regular (non-variation) ones; each is
 * null when it has never been counted.
 */
export const variantRefValidator = v.object({
  _id: v.id("selectorOptions"),
  level: catalogLevelValidator,
  name: v.string(),
  kind: variantKindValidator,
  variantType: v.union(pathNodeValidator, v.null()),
  insert: v.union(pathNodeValidator, v.null()),
  parallel: v.union(pathNodeValidator, v.null()),
  cardCount: v.union(v.number(), v.null()),
  /** The stored count of its regular (non-variation) cards; null when never counted. */
  baseCardCount: v.union(v.number(), v.null()),
  /**
   * NEO-816 — the operator-typed Display Name on an insert or parallel row
   * (`metadata.displayName`); absent when none was typed. A collector-facing
   * label shows it in place of `name`.
   */
  displayName: v.optional(v.string()),
  /**
   * NEO-816 — the Display Name of the insert a parallel-level row sits under
   * (read from the chain); absent when the row has no insert above it or the
   * insert has none.
   */
  insertDisplayName: v.optional(v.string()),
});

/** NEO-743 — every chip is a feature; in step with `RULE_FEATURES` (`lib/collection/binder-rule.ts`). */
export const cardFeatureValidator = v.union(
  v.literal("RC"),
  v.literal("AU"),
  v.literal("Relic"),
  v.literal("SP"),
  v.literal("SSP"),
  v.literal("PROSPECT"),
  v.literal("MGR"),
  v.literal("VAR"),
  v.literal("ERR"),
  v.literal("UER"),
  v.literal("FY"),
  v.literal("CASEHIT"),
  v.literal("REPRINT"),
  v.literal("TC"),
  v.literal("CL"),
  v.literal("LL"),
  v.literal("AS"),
  v.literal("HL"),
  v.literal("RB"),
  v.literal("PS"),
  v.literal("AW"),
  v.literal("CO"),
  v.literal("DP"),
  v.literal("IR"),
  v.literal("PB"),
  v.literal("1ST"),
);

export const cardPlayerValidator = v.object({
  _id: v.id("players"),
  name: v.string(),
  /** The name the card printed, when it differs from the player's name. */
  nameOnCard: v.optional(v.string()),
});

export const cardTeamValidator = v.object({
  _id: v.id("teams"),
  /** The nickname ("Padres"). */
  name: v.string(),
  /** Where the team is from: a city, a school, a sponsor. */
  location: v.optional(v.string()),
  primaryColor: v.optional(v.string()),
  secondaryColor: v.optional(v.string()),
});

/** A card as a collector sees it, without its path. */
export const catalogCardFields = {
  _id: v.id("cardChecklist"),
  /** A string ("13b" exists), and never unique, even inside one set. */
  cardNumber: v.string(),
  cardName: v.string(),
  sortOrder: v.number(),
  /** The card-bearing row it hangs off (`cardChecklist.selectorOptionId`). */
  variantId: v.id("selectorOptions"),
  printRun: v.optional(v.number()),
  /** NEO-714 — a known print run that is not serial numbered (never `/N`). */
  unnumberedPrintRun: v.optional(v.number()),
  /** Image or photo variation name ("Sliding"). */
  cardVariation: v.optional(v.string()),
  /** Set on a variation: the regular card it is a variation of. */
  variationOfCardId: v.optional(v.id("cardChecklist")),
  /** NEO-367 — NB's own note about the card ("short print, about 1:120"). */
  notes: v.optional(v.string()),
  features: v.array(cardFeatureValidator),
  /** NEO-363 — required on every card, never blank. */
  listingTitle: v.string(),
  players: v.array(cardPlayerValidator),
  teams: v.array(cardTeamValidator),
  /**
   * NEO-528 — players pictured on the card who are not its subject ("Also
   * pictured"), never one of `players`. Absent when there are none.
   */
  secondaryPlayers: v.optional(v.array(cardPlayerValidator)),
};
export const catalogCardValidator = v.object(catalogCardFields);

/** A card with its set and variant, for a list that mixes sets. */
export const catalogCardWithPathValidator = v.object({
  ...catalogCardFields,
  set: v.union(setRefValidator, v.null()),
  variant: v.union(variantRefValidator, v.null()),
});

export type PathNode = Infer<typeof pathNodeValidator>;
export type SetRef = Infer<typeof setRefValidator>;
export type VariantRef = Infer<typeof variantRefValidator>;
export type CatalogCard = Infer<typeof catalogCardValidator>;
export type CatalogCardWithPath = Infer<typeof catalogCardWithPathValidator>;
export type CardFeature = Infer<typeof cardFeatureValidator>;

// ───────────────────────────────────────────────────────────────────────────
// Pure pieces
// ───────────────────────────────────────────────────────────────────────────

/**
 * The card's traits, read from its chips through the one shared reading
 * (NEO-693, `cardTraits`). The raw chips never leave; only these words do.
 */
export function cardFeatures(card: CardRow, tags?: AttributeTagMap): CardFeature[] {
  // NEO-743 — `tags` is the card-tag vocabulary (`CatalogReader.tagsFor`).
  // NEO-915: a card-type rule (LL, CO ...) matches by the stored token OR by a
  // tag's chip text, so a rule survives an edit on the Tags page: an "HC" tag
  // whose chip is "CO" is a CO card, and so is a stored "CO" whose chip an
  // admin renamed. The fixed 13 and their words stay as they were.
  const traits = cardTraits({
    attributes: card.attributes,
    features: card.features,
    cardVariation: card.cardVariation,
    variationOfCardId: card.variationOfCardId,
  }, tags);
  const has = (feature: CardFeature): boolean => {
    switch (feature) {
      case "RC":
        return traits.rookie;
      case "AU":
        return traits.autograph;
      case "Relic":
        return traits.relic;
      // SP reads either mark (SP or SSP), as it always has.
      case "SP":
        return traits.shortPrint !== undefined;
      case "SSP":
        return traits.shortPrint === "SSP";
      case "PROSPECT":
        return traits.prospect;
      case "VAR":
        return traits.variation.isVariation;
      case "CASEHIT":
        return traits.caseHit;
      case "REPRINT":
        return traits.reprint;
      // The remaining chips are present when the card carries the token, or a
      // tag whose chip reads as it (NEO-915).
      default:
        return (
          hasAttribute(card.attributes, feature, tags) ||
          cardChips(card.attributes, tags).some((c) => c.chip.toUpperCase() === feature.toUpperCase())
        );
    }
  };
  return RULE_FEATURES.filter(has);
}

/** Order for a variant type's kind: Base, then Insert, then Parallel, then none. */
export function kindRank(kind: VariantTypeKind | undefined): number {
  if (kind === "base") return 0;
  if (kind === "insert") return 1;
  if (kind === "parallel") return 2;
  return 3;
}

function node(row: Row | undefined): PathNode | null {
  return row ? { _id: row._id, name: row.value } : null;
}

/**
 * A card-bearing row as a `VariantRef`, from the rows above it: for a caller
 * that already holds them (a set walk), `CatalogReader.variantRef` otherwise.
 */
export function variantRefOf(
  self: Row,
  above: { variantType: Row | undefined; insert: Row | undefined; parallel: Row | undefined },
): VariantRef {
  const displayName = typedDisplayName(self);
  const insertDisplayName = self.level === "parallel" ? typedDisplayName(above.insert) : undefined;
  return {
    _id: self._id,
    level: self.level,
    name: self.value,
    kind: variantTypeKind(above.variantType) ?? null,
    variantType: node(above.variantType),
    insert: node(above.insert),
    parallel: node(above.parallel),
    cardCount: self.cardCount ?? null,
    baseCardCount: self.nonVariationCardCount ?? null,
    ...(displayName ? { displayName } : {}),
    ...(insertDisplayName ? { insertDisplayName } : {}),
  };
}

// ───────────────────────────────────────────────────────────────────────────
// The reader
// ───────────────────────────────────────────────────────────────────────────

/**
 * Per-call cache over the rows a card list touches. One instance per query or
 * mutation; never shared across calls.
 */
export class CatalogReader {
  private rows = new Map<string, Row | null>();
  private players = new Map<string, Doc<"players"> | null>();
  private teams = new Map<string, Doc<"teams"> | null>();
  private chains = new Map<string, Map<string, Row> | null>();
  private tagCache: AttributeTagReadCache = newAttributeTagReadCache();

  constructor(private readonly ctx: Ctx) {}

  /**
   * NEO-743 — the card-tag vocabulary for `card`, read once per reader and
   * only when the card carries a chip the code does not name (most cards cost
   * no read). The one place the collection side gets the map.
   */
  async tagsFor(card: CardRow): Promise<AttributeTagMap | undefined> {
    return await tagMapForAttributes(this.ctx, card.attributes, this.tagCache);
  }

  async row(id: Id<"selectorOptions">): Promise<Row | null> {
    const key = id as string;
    if (!this.rows.has(key)) this.rows.set(key, await this.ctx.db.get(id));
    return this.rows.get(key) ?? null;
  }

  /**
   * The row and its ancestors keyed by level, nearest first wins. Null when
   * the row itself is gone.
   */
  async chain(id: Id<"selectorOptions">): Promise<Map<string, Row> | null> {
    const key = id as string;
    if (this.chains.has(key)) return this.chains.get(key) ?? null;
    const start = await this.row(id);
    if (!start) {
      this.chains.set(key, null);
      return null;
    }
    const byLevel = new Map<string, Row>();
    let cursor: Row | null = start;
    let depth = 0;
    while (cursor && depth < MAX_ANCESTOR_DEPTH) {
      if (!byLevel.has(cursor.level)) byLevel.set(cursor.level, cursor);
      if (cursor.level === "sport" || !cursor.parentId) break;
      cursor = await this.row(cursor.parentId);
      depth += 1;
    }
    this.chains.set(key, byLevel);
    return byLevel;
  }

  /** The set a row sits under (itself when it is one), as a `SetRef`. */
  async setRef(id: Id<"selectorOptions">): Promise<SetRef | null> {
    const chain = await this.chain(id);
    const set = chain?.get("setName");
    if (!chain || !set) return null;
    const year = chain.get("year");
    const manufacturer = chain.get("manufacturer");
    const brandUnknown = manufacturer?.metadata?.isBrandUnknown === true;
    return {
      _id: set._id,
      name: set.value,
      season: set.features?.season ?? year?.value ?? "",
      sport: node(chain.get("sport")),
      year: node(year),
      // NEO-527: the brand-unknown row keeps its id (navigation needs it) but
      // never sends its name, so no reply (the anonymous public one included)
      // carries it, whatever a client does with the flag.
      manufacturer: manufacturer && brandUnknown ? { _id: manufacturer._id, name: "" } : node(manufacturer),
      ...(brandUnknown ? { manufacturerBrandUnknown: true as const } : {}),
    };
  }

  /** A card-bearing row as a `VariantRef`. Null above the variant levels. */
  async variantRef(id: Id<"selectorOptions">): Promise<VariantRef | null> {
    const chain = await this.chain(id);
    const self = await this.row(id);
    if (!chain || !self) return null;
    if (
      self.level !== "variantType" &&
      self.level !== "insert" &&
      self.level !== "parallel"
    ) {
      return null;
    }
    return variantRefOf(self, {
      variantType: chain.get("variantType"),
      insert: chain.get("insert"),
      parallel: chain.get("parallel"),
    });
  }

  private async player(id: Id<"players">): Promise<Doc<"players"> | null> {
    const key = id as string;
    if (!this.players.has(key)) this.players.set(key, await this.ctx.db.get(id));
    return this.players.get(key) ?? null;
  }

  private async team(id: Id<"teams">): Promise<Doc<"teams"> | null> {
    const key = id as string;
    if (!this.teams.has(key)) this.teams.set(key, await this.ctx.db.get(id));
    return this.teams.get(key) ?? null;
  }

  /** A card row as a collector sees it. A vanished player or team is skipped. */
  async card(card: CardRow): Promise<CatalogCard> {
    const links =
      card.playerLinks ??
      (card.playerIds ?? []).map((playerId) => ({ playerId, nameOnCard: "" }));
    const seenPlayers = new Set<string>();
    const players: CatalogCard["players"] = [];
    for (const link of links) {
      if (seenPlayers.has(link.playerId as string)) continue;
      seenPlayers.add(link.playerId as string);
      const p = await this.player(link.playerId);
      if (!p) continue;
      const printed = link.nameOnCard.trim();
      players.push({
        _id: p._id,
        name: p.name,
        ...(printed && printed !== p.name ? { nameOnCard: printed } : {}),
      });
    }
    // NEO-528 — "Also pictured": the card's cameos, minus anyone it already
    // carries as its own player (a later edit can make a cameo the subject).
    const secondaryPlayers: NonNullable<CatalogCard["secondaryPlayers"]> = [];
    for (const playerId of card.secondaryPlayerIds ?? []) {
      if (seenPlayers.has(playerId as string)) continue;
      if ((card.playerIds ?? []).includes(playerId)) continue;
      seenPlayers.add(playerId as string);
      const p = await this.player(playerId);
      if (!p) continue;
      secondaryPlayers.push({ _id: p._id, name: p.name });
    }
    const seenTeams = new Set<string>();
    const teams: CatalogCard["teams"] = [];
    for (const teamId of card.teamOnCardIds ?? []) {
      if (seenTeams.has(teamId as string)) continue;
      seenTeams.add(teamId as string);
      const t = await this.team(teamId);
      if (!t) continue;
      teams.push({
        _id: t._id,
        name: t.name,
        ...(t.location ? { location: t.location } : {}),
        ...(t.colors?.primary ? { primaryColor: t.colors.primary } : {}),
        ...(t.colors?.secondary ? { secondaryColor: t.colors.secondary } : {}),
      });
    }
    return {
      _id: card._id,
      cardNumber: card.cardNumber,
      cardName: card.cardName,
      sortOrder: card.sortOrder,
      variantId: card.selectorOptionId,
      ...(card.printRun !== undefined ? { printRun: card.printRun } : {}),
      ...(card.unnumberedPrintRun !== undefined
        ? { unnumberedPrintRun: card.unnumberedPrintRun }
        : {}),
      ...(card.cardVariation ? { cardVariation: card.cardVariation } : {}),
      ...(card.variationOfCardId
        ? { variationOfCardId: card.variationOfCardId }
        : {}),
      ...(card.notes ? { notes: card.notes } : {}),
      features: cardFeatures(card, await this.tagsFor(card)),
      listingTitle: card.listingTitle,
      players,
      teams,
      ...(secondaryPlayers.length > 0 ? { secondaryPlayers } : {}),
    };
  }

  /** A card with its set and variant. */
  async cardWithPath(card: CardRow): Promise<CatalogCardWithPath> {
    return {
      ...(await this.card(card)),
      set: await this.setRef(card.selectorOptionId),
      variant: await this.variantRef(card.selectorOptionId),
    };
  }
}

// ───────────────────────────────────────────────────────────────────────────
// Counts
// ───────────────────────────────────────────────────────────────────────────

/** A row's two counts: every card, and the regular (non-variation) cards. */
export type CardTotals = { all: number | null; base: number | null };

/**
 * How many cards hang off a row, both ways: `all` is every card row
 * (`cardCount`), `base` the ones with no `variationOfCardId`
 * (`nonVariationCardCount`). A stored value wins; an absent one is counted by
 * hand on `by_selector_option` while `budget.left` allows, else null.
 *
 * The fallback exists for rows written before NEO-358's ledger and not yet
 * reached by `backfillVariantCardCounts`. It is never written back from a
 * query.
 */
export async function cardTotals(
  ctx: Ctx,
  row: Row,
  budget: { left: number },
): Promise<CardTotals> {
  const storedAll = typeof row.cardCount === "number" ? row.cardCount : null;
  const storedBase =
    typeof row.nonVariationCardCount === "number"
      ? row.nonVariationCardCount
      : null;
  if (storedAll !== null && storedBase !== null) {
    return { all: storedAll, base: storedBase };
  }
  if (budget.left <= 0) return { all: storedAll, base: storedBase };
  const cap = budget.left;
  const rows = await ctx.db
    .query("cardChecklist")
    .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", row._id))
    .take(cap + 1);
  budget.left -= Math.min(rows.length, cap);
  if (rows.length > cap) return { all: storedAll, base: storedBase };
  return {
    all: storedAll ?? rows.length,
    base: storedBase ?? rows.filter((r) => !r.variationOfCardId).length,
  };
}
