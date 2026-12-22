/**
 * NEO-362 — smart binders: a binder the collector made, carrying a rule that
 * HELPS fill it (Jason, 2026-10-27). The rule never moves a card. It drives:
 *
 *   - "Find cards for this binder" (`findCards`): the collector's own copies
 *     that fit the rule and live anywhere else (another binder, Main, a box),
 *     each with its home, so they can be moved here. Never run on its own.
 *   - Declines (`decline`, `undecline`, `declined`): per binder, per CARD.
 *     Find cards leaves a declined card out; the Declined view lists them so
 *     one can be pulled back in.
 *   - The Checklists filter and "outside the rule" (`ruleFits`, and the
 *     older `matchingCards`): which of some cards fit the rule, and which of
 *     those fit only as a cameo (NEO-528).
 *   - Empty slots (`needs`): the catalog cards a binder is missing, for a
 *     smart binder every card its rule matches, for a binder sorted by
 *     checklist every card of the checklists it holds.
 *
 * Every function is signed-in and reads ONLY the caller's rows; a binder that
 * is not theirs reads like one that does not exist. The rule is evaluated by
 * `lib/collection/binder-rule.ts` over a card's NB facts (`FactReader`):
 * players, the teams printed on the card, the players' stints, the set,
 * brand, year and sport the card files under, its features, its print run,
 * and (NEO-528) who else is pictured on it, for a rule whose cameo option is
 * on. NB data only, keyed on ids: no marketplace field is read here.
 */

import { v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import { internalAction, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireSignedIn } from "./auth";
import { MAX_OWNED_FIT_CARDS, heldReader, homeMarks, parallelReader } from "./binderFits";
import { cardPlayerLinkPage } from "./cardPlayerLinks";
import { cardSecondaryPlayerLinkPage } from "./cardSecondaryPlayers";
import { cardIdsForTeam } from "./cardTeamLinks";
import { COLLECTION_ERRORS, MAX_CONTAINERS, MAX_LINES_PER_CARD, copyOut, copyValidator, refuse } from "./collection";
import { MAX_DRILL_ITEMS, MAX_VARIANT_CARDS, walkSetVariants } from "./collectionCatalog";
import { CatalogReader, cardFeatures, catalogCardWithPathValidator } from "./lib/catalogView";
import { brandedSetLabel } from "./lib/listingLabels";
import type { collectionRuleValidator } from "./schema";
import { teamFullName } from "../lib/teams/team-name";
import {
  MAX_RULE_IDS,
  MAX_SORTED_LINES,
  MAX_SUGGEST_CARDS,
  ruleCanUseSecondaryPlayers,
  ruleFit,
  ruleIds,
  ruleProblem,
  yearOfSeason,
  type CardFacts,
  type RuleFit,
  type StoredRule,
  type StoredRuleLeaf,
} from "../lib/collection/binder-rule";

type Ctx = Pick<QueryCtx, "db">;
type CardRow = Doc<"cardChecklist">;
type ContainerRow = Doc<"collectionContainers">;
export type Rule = typeof collectionRuleValidator.type;

/** Declines one binder may hold. */
export const MAX_DECLINES = 2000;
/** Empty slots one read returns: a hundred pages of nine. */
export const MAX_NEEDS = 900;
/** Cards one `matchingCards` call checks. */
export const MAX_MATCH_CARDS = 200;
/** Copies one Find cards page reads. */
export const MAX_FIND_PAGE = 100;
export { MAX_SORTED_LINES, MAX_SUGGEST_CARDS };
/**
 * Is a variant row a parallel? Lives in `binderFits.ts` (which this module
 * imports, never the reverse); re-exported for the dashboard's checklist.
 */
export { parallelReader };
/** Checklists a binder sorted by checklist draws empty slots for. */
export const MAX_NEED_CHECKLISTS = 30;
/** Catalog cards one empty-slot read may look at before it stops early. */
export const MAX_CANDIDATES = 4000;
/** Lines of one card the Declined view lists. */
const DECLINED_LINES_PER_CARD = 10;

// ───────────────────────────────────────────────────────────────────────────
// A card's facts
// ───────────────────────────────────────────────────────────────────────────

/** Reads what a rule needs to know about cards, caching every row it touches. One per call. */
export class FactReader {
  readonly catalog: CatalogReader;
  private players = new Map<string, Doc<"players"> | null>();

  constructor(private readonly ctx: Ctx) {
    this.catalog = new CatalogReader(ctx);
  }

  private async player(id: Id<"players">): Promise<Doc<"players"> | null> {
    const key = id as string;
    if (!this.players.has(key)) this.players.set(key, await this.ctx.db.get(id));
    return this.players.get(key) ?? null;
  }

  /**
   * `cameos`: the rule's cameo option is on (`StoredRule.secondaryPlayers`).
   * Off, the card's also-on-this-card players are never read: a binder that
   * did not ask for cameos costs not one extra `get` for them, and its facts
   * carry none (`ruleFit` would ignore them anyway).
   */
  async facts(card: CardRow, { cameos }: { cameos: boolean }): Promise<CardFacts> {
    const playerIds = new Set<string>();
    for (const id of card.playerIds ?? []) playerIds.add(id as string);
    for (const link of card.playerLinks ?? []) playerIds.add(link.playerId as string);
    const playedForIds = new Set<string>();
    let hallOfFame = false;
    for (const id of playerIds) {
      const player = await this.player(id as Id<"players">);
      if (!player) continue;
      if (player.isHallOfFame) hallOfFame = true;
      // NEO-738 — "played for" is the whole career: managing counts too.
      for (const stint of player.teamYears ?? []) playedForIds.add(stint.teamId as string);
    }
    // NEO-528 — who else is pictured on the card. Never a player it already
    // carries, and read only by a positive player or Hall of Fame line of a
    // rule whose cameo option is on: `playedFor`, `team` and negated lines
    // stay on the card's own players (`ruleFit`).
    const secondaryPlayerIds = new Set<string>();
    let secondaryHallOfFame = false;
    for (const id of cameos ? (card.secondaryPlayerIds ?? []) : []) {
      if (playerIds.has(id as string) || secondaryPlayerIds.has(id as string)) continue;
      const player = await this.player(id);
      if (!player) continue;
      secondaryPlayerIds.add(id as string);
      if (player.isHallOfFame) secondaryHallOfFame = true;
    }
    // A card that shows him on a team is proof he played for it, whether or
    // not his stints say so yet (most players have none on file).
    const teamIds = new Set((card.teamOnCardIds ?? []).map((id) => id as string));
    for (const id of teamIds) playedForIds.add(id);
    const chain = await this.catalog.chain(card.selectorOptionId);
    const set = chain?.get("setName");
    const yearRow = chain?.get("year");
    const season = set?.features?.season ?? yearRow?.value;
    return {
      playerIds,
      teamIds,
      playedForIds,
      hallOfFame,
      sportId: (chain?.get("sport")?._id as string | undefined) ?? null,
      brandId: (chain?.get("manufacturer")?._id as string | undefined) ?? null,
      setId: (set?._id as string | undefined) ?? null,
      year: yearOfSeason(season),
      features: new Set(cardFeatures(card, await this.catalog.tagsFor(card))),
      printRun: typeof card.printRun === "number" && card.printRun > 0 ? card.printRun : null,
      secondaryPlayerIds,
      secondaryHallOfFame,
    };
  }

  /** NEO-528 — how the card fits the rule: on its own players, as a cameo, or not (null). */
  async fit(rule: Rule, card: CardRow): Promise<RuleFit | null> {
    const stored = rule as StoredRule;
    return ruleFit(stored, await this.facts(card, { cameos: stored.secondaryPlayers === true }));
  }

  async matches(rule: Rule, card: CardRow): Promise<boolean> {
    return (await this.fit(rule, card)) !== null;
  }
}

// ───────────────────────────────────────────────────────────────────────────
// Checking and naming a rule
// ───────────────────────────────────────────────────────────────────────────

const LEVEL_OF: Partial<Record<StoredRuleLeaf["kind"], string>> = {
  sport: "sport",
  brand: "manufacturer",
  set: "setName",
};

function dedupe<T extends string>(ids: readonly T[]): T[] {
  return [...new Set(ids)];
}

/**
 * The rule as stored: checked (`ruleProblem`), every id the right kind of
 * row and still there, id lists without repeats. Refuses with the words to
 * show.
 */
export async function cleanRule(ctx: Ctx, raw: Rule): Promise<Rule> {
  const terms = raw.terms.map((term) => {
    const test = term.test;
    const out =
      test.kind === "player"
        ? { ...test, playerIds: dedupe(test.playerIds) }
        : test.kind === "team" || test.kind === "playedFor"
          ? { ...test, teamIds: dedupe(test.teamIds) }
          : test.kind === "sport"
            ? { ...test, sportIds: dedupe(test.sportIds) }
            : test.kind === "brand"
              ? { ...test, brandIds: dedupe(test.brandIds) }
              : test.kind === "set"
                ? { ...test, setIds: dedupe(test.setIds) }
                : test;
    return { ...(term.negate ? { negate: true as const } : {}), test: out };
  });
  // NEO-528 — the cameo option travels with the rule, and is dropped from a
  // rule where it could change nothing (no positive player or Hall of Fame
  // line), so a stored rule never claims an option that does nothing.
  const secondaryPlayers = raw.secondaryPlayers === true && ruleCanUseSecondaryPlayers({ terms });
  const rule: Rule = { version: 1, match: raw.match, terms, ...(secondaryPlayers ? { secondaryPlayers: true as const } : {}) };
  const problem = ruleProblem(rule as StoredRule);
  if (problem) refuse(COLLECTION_ERRORS.invalid, problem);
  for (const { test } of rule.terms) {
    if (test.kind === "player") {
      for (const id of test.playerIds) {
        if (!(await ctx.db.get(id))) refuse(COLLECTION_ERRORS.invalid, "One of the rule's players isn't in Neon Binder anymore. Pick them again.");
      }
    }
    if (test.kind === "team" || test.kind === "playedFor") {
      for (const id of test.teamIds) {
        if (!(await ctx.db.get(id))) refuse(COLLECTION_ERRORS.invalid, "One of the rule's teams isn't in Neon Binder anymore. Pick it again.");
      }
    }
    const level = LEVEL_OF[test.kind];
    if (level) {
      const ids =
        test.kind === "sport" ? test.sportIds : test.kind === "brand" ? test.brandIds : test.kind === "set" ? test.setIds : [];
      for (const id of ids) {
        const row = await ctx.db.get(id);
        if (!row || row.level !== level) {
          refuse(COLLECTION_ERRORS.invalid, `One of the rule's ${test.kind}s isn't in Neon Binder anymore. Pick it again.`);
        }
      }
    }
  }
  return rule;
}

/**
 * NEO-726 — the rule with one player's id swapped for another's in every
 * `player` line (negated lines too), repeats dropped, first kept. Pure. The
 * same object comes back when no line names `from`, so a caller can tell by
 * identity whether anything changed.
 */
export function replacePlayerInRule(rule: Rule, from: Id<"players">, to: Id<"players">): Rule {
  let changed = false;
  const terms = rule.terms.map((term) => {
    const test = term.test;
    if (test.kind !== "player" || !test.playerIds.includes(from)) return term;
    changed = true;
    return { ...term, test: { ...test, playerIds: dedupe(test.playerIds.map((id) => (id === from ? to : id))) } };
  });
  return changed ? { ...rule, terms } : rule;
}

export const ruleNameValidator = v.object({ id: v.string(), name: v.string() });

/**
 * What each id a rule names reads as, for the rule in words: a player's
 * name, a team's full name, a set as its cards' titles name it, "2024 Topps Chrome"
 * (`brandedSetLabel`, NEO-527), a brand or sport row's value. An id that no longer resolves is left out (the words say
 * "a player that's gone").
 */
export async function ruleNames(ctx: Ctx, rule: Rule): Promise<Array<typeof ruleNameValidator.type>> {
  const ids = ruleIds(rule as StoredRule);
  const reader = new CatalogReader(ctx);
  const out: Array<typeof ruleNameValidator.type> = [];
  for (const raw of ids.players) {
    const id = ctx.db.normalizeId("players", raw);
    const row = id ? await ctx.db.get(id) : null;
    if (row) out.push({ id: raw, name: row.name });
  }
  for (const raw of ids.teams) {
    const id = ctx.db.normalizeId("teams", raw);
    const row = id ? await ctx.db.get(id) : null;
    if (row) out.push({ id: raw, name: teamFullName(row) });
  }
  for (const raw of ids.options) {
    const id = ctx.db.normalizeId("selectorOptions", raw);
    const row = id ? await ctx.db.get(id) : null;
    if (!row) continue;
    if (row.level === "setName") {
      const set = await reader.setRef(row._id);
      // NEO-527: named as its cards' titles name it (`brandedSetLabel`), so the
      // year's brand-unknown row is left out and "Topps Topps Chrome" collapses.
      out.push({ id: raw, name: set ? brandedSetLabel(set) : row.value });
    } else if (row.level === "manufacturer" && row.metadata?.isBrandUnknown === true) {
      // NEO-527: a rule naming it reads as one whose brand is gone.
      continue;
    } else {
      out.push({ id: raw, name: row.value });
    }
  }
  return out;
}

// ───────────────────────────────────────────────────────────────────────────
// The catalog side: which cards a rule could match
// ───────────────────────────────────────────────────────────────────────────

/** A leaf the catalog can be walked from without reading every card. */
function walkable(leaf: StoredRuleLeaf): boolean {
  return leaf.kind === "player" || leaf.kind === "team" || leaf.kind === "set" || leaf.kind === "brand";
}

const WALK_PREFERENCE: Array<StoredRuleLeaf["kind"]> = ["set", "player", "team", "brand"];

/**
 * How a set walk takes one variant's cards: every one, none, or (NEO-925)
 * only some (the collector's own cards of a parallel). `deferred`: a
 * parallel the binder holds no card of, kept only while there is room under
 * `MAX_CANDIDATES` once every other card is in (`Candidates.finish`).
 */
type VariantTake =
  | { take: "all"; deferred?: boolean }
  | { take: "none" }
  | { take: "some"; cardIds: ReadonlyArray<Id<"cardChecklist">>; deferred: true };
/** Says how a set walk takes one variant of the set `setId`. */
type VariantFilter = (variantId: Id<"selectorOptions">, setId: Id<"selectorOptions">) => Promise<VariantTake>;

/**
 * The catalog cards a walk gathers, in walk order, deduped. The cap counts
 * every card but a deferred one (NEO-925), so a walk with no deferred cards
 * stops exactly where it always did. A deferred card is added only while the
 * list is under the cap, and `finish` drops deferred cards from the tail
 * until it fits again, so each card keeps its walk position (the empty slots
 * are drawn in that order). It also keeps, for a set walk, each card's set
 * and the card row it already read, so the planner never reads one twice.
 * A `soft` deferred card (one the collector owns of a parallel the binder
 * holds no card of, kept while `allParallels` is off) is a bonus: leaving it
 * out never makes the list incomplete.
 */
class Candidates {
  readonly cardIds: Array<Id<"cardChecklist">> = [];
  readonly deferred = new Set<string>();
  readonly soft = new Set<string>();
  readonly setOf = new Map<string, Id<"selectorOptions">>();
  readonly docs = new Map<string, CardRow>();
  complete = true;
  /** The cap stopped the walk. */
  capped = false;
  private seen = new Set<string>();
  private firm = 0;

  /** Room for another deferred card. */
  hasRoom(): boolean {
    return this.cardIds.length < MAX_CANDIDATES;
  }

  /** False stops the walk: the cap is reached. */
  add(
    id: Id<"cardChecklist">,
    from?: { setId?: Id<"selectorOptions">; doc?: CardRow; deferred?: boolean; soft?: boolean },
  ): boolean {
    const key = id as string;
    if (this.seen.has(key)) return true;
    if (from?.deferred) {
      if (!this.hasRoom()) {
        if (!from.soft) this.complete = false;
        return true;
      }
    } else {
      if (this.firm >= MAX_CANDIDATES) {
        this.complete = false;
        this.capped = true;
        return false;
      }
      this.firm += 1;
    }
    this.seen.add(key);
    this.cardIds.push(id);
    if (from?.deferred) this.deferred.add(key);
    if (from?.deferred && from.soft) this.soft.add(key);
    if (from?.setId) this.setOf.set(key, from.setId);
    if (from?.doc) this.docs.set(key, from.doc);
    return true;
  }

  /** Deferred cards off the tail while over the cap; only dropping a non-soft one leaves the list incomplete. */
  finish(): void {
    let over = this.cardIds.length - MAX_CANDIDATES;
    for (let i = this.cardIds.length - 1; i >= 0 && over > 0; i -= 1) {
      const key = this.cardIds[i] as string;
      if (!this.deferred.has(key)) continue;
      if (!this.soft.has(key)) this.complete = false;
      this.cardIds.splice(i, 1);
      over -= 1;
    }
  }
}

async function cardsUnderSet(
  ctx: Ctx,
  setId: Id<"selectorOptions">,
  list: Candidates,
  filter?: VariantFilter,
): Promise<boolean> {
  let going = true;
  await walkSetVariants(ctx, setId, async (row) => {
    const how: VariantTake = filter ? await filter(row._id, setId) : { take: "all" };
    if (how.take === "none") return true;
    if (how.take === "some") {
      for (const id of how.cardIds) if (!list.add(id, { setId, deferred: true, soft: true })) return (going = false);
      return true;
    }
    if (how.deferred && !list.hasRoom()) {
      list.complete = false;
      return true;
    }
    const cards = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", row._id))
      .take(MAX_VARIANT_CARDS);
    for (const card of cards) {
      if (!list.add(card._id, { setId, doc: card, deferred: how.deferred })) return (going = false);
    }
    return true;
  });
  return going;
}

/**
 * Cards a walkable leaf names, into `list` (whose cap stops the walk). With
 * `cameos` (NEO-528: the rule's cameo option is on) a player leaf also walks
 * the cards he is only pictured on. `filter` shapes a set or brand walk
 * variant by variant; a player or team walk takes every card it meets.
 */
async function leafCards(
  ctx: Ctx,
  leaf: StoredRuleLeaf,
  list: Candidates,
  filter?: VariantFilter,
  cameos = false,
): Promise<void> {
  const add = (id: Id<"cardChecklist">) => list.add(id);
  if (leaf.kind === "player") {
    for (const raw of leaf.playerIds) {
      const id = ctx.db.normalizeId("players", raw);
      if (!id) continue;
      const links = await cardPlayerLinkPage(ctx, id, null, MAX_CANDIDATES);
      for (const link of links) if (!add(link.cardChecklistId)) return;
      if (cameos) {
        const pictured = await cardSecondaryPlayerLinkPage(ctx, id, null, MAX_CANDIDATES);
        for (const link of pictured) if (!add(link.cardChecklistId)) return;
      }
    }
  } else if (leaf.kind === "team") {
    for (const raw of leaf.teamIds) {
      const id = ctx.db.normalizeId("teams", raw);
      if (!id) continue;
      for (const cardId of await cardIdsForTeam(ctx, id, MAX_CANDIDATES)) if (!add(cardId)) return;
    }
  } else if (leaf.kind === "set") {
    for (const raw of leaf.setIds) {
      const id = ctx.db.normalizeId("selectorOptions", raw);
      if (id && !(await cardsUnderSet(ctx, id, list, filter))) return;
    }
  } else if (leaf.kind === "brand") {
    for (const raw of leaf.brandIds) {
      const id = ctx.db.normalizeId("selectorOptions", raw);
      if (!id) continue;
      const sets = await ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) => q.eq("level", "setName").eq("parentId", id))
        .take(MAX_DRILL_ITEMS);
      for (const set of sets) if (!(await cardsUnderSet(ctx, set._id, list, filter))) return;
    }
  }
}

/**
 * The catalog cards worth testing against a rule: one walkable leaf's cards
 * for an all-of rule, every leaf's for an any-of rule. `supported: false`
 * when the rule has no such way in (only years, a sport, features, a print
 * run, Hall of Fame or "played for"): the catalog is too big to test card by
 * card, so those rules show no empty slots. `complete: false` when the walk
 * stopped at `MAX_CANDIDATES` (or, NEO-925, left out a deferred card that is
 * not soft: a parallel's cards with `allParallels` on).
 */
async function catalogCandidates(
  ctx: Ctx,
  rule: Rule,
  filter?: VariantFilter,
): Promise<{ list: Candidates; supported: boolean }> {
  const positive = rule.terms.filter((t) => !t.negate).map((t) => t.test as StoredRuleLeaf);
  let leaves: StoredRuleLeaf[] = [];
  if (rule.match === "all") {
    for (const kind of WALK_PREFERENCE) {
      const leaf = positive.find((l) => l.kind === kind);
      if (leaf) {
        leaves = [leaf];
        break;
      }
    }
  } else if (rule.terms.every((t) => !t.negate && walkable(t.test as StoredRuleLeaf))) {
    leaves = positive;
  }
  const list = new Candidates();
  if (leaves.length === 0) return { list, supported: false };
  const cameos = rule.secondaryPlayers === true;
  for (const leaf of leaves) {
    if (list.capped) break;
    await leafCards(ctx, leaf, list, filter, cameos);
  }
  list.finish();
  return { list, supported: true };
}

// ───────────────────────────────────────────────────────────────────────────
// Reads
// ───────────────────────────────────────────────────────────────────────────

/** The caller's own binder (never Main, a box or a shelf), or null. */
async function ownBinder(ctx: Ctx, ownerId: string, raw: string): Promise<ContainerRow | null> {
  const id = ctx.db.normalizeId("collectionContainers", raw);
  const row = id ? await ctx.db.get(id) : null;
  if (!row || row.ownerId !== ownerId || row.kind !== "binder") return null;
  if (row.system === "want" || row.system === "trade") return null;
  return row;
}

async function declinedIds(ctx: Ctx, ownerId: string, binderId: Id<"collectionContainers">): Promise<Set<string>> {
  const rows = await ctx.db
    .query("collectionBinderDeclines")
    .withIndex("by_owner_binder_card", (q) => q.eq("ownerId", ownerId).eq("binderId", binderId))
    .take(MAX_DECLINES);
  return new Set(rows.map((r) => r.cardId as string));
}

/** NEO-528 — one card that fits a rule; `secondary` when only as a cameo. */
export const ruleFitValidator = v.object({
  cardId: v.string(),
  secondary: v.optional(v.literal(true)),
});

async function fitsOf(
  ctx: Ctx,
  ownerId: string,
  containerId: string,
  cardIds: readonly string[],
): Promise<Array<typeof ruleFitValidator.type>> {
  if (cardIds.length > MAX_MATCH_CARDS) {
    refuse(COLLECTION_ERRORS.invalid, `At most ${MAX_MATCH_CARDS} cards per call.`);
  }
  const binder = await ownBinder(ctx, ownerId, containerId);
  if (!binder?.rule) return [];
  const facts = new FactReader(ctx);
  const out: Array<typeof ruleFitValidator.type> = [];
  for (const raw of cardIds) {
    const id = ctx.db.normalizeId("cardChecklist", raw);
    const card = id ? await ctx.db.get(id) : null;
    const fit = card ? await facts.fit(binder.rule, card) : null;
    if (fit) out.push({ cardId: raw, ...(fit === "secondary" ? { secondary: true as const } : {}) });
  }
  return out;
}

/**
 * NEO-528 — which of `cardIds` fit the binder's rule, in the order asked,
 * each marked `secondary` when it fits only because the binder's cameo option
 * let a player or Hall of Fame line see who else is pictured. A binder
 * without a rule (or not the caller's) fits nothing; a bad id or a private
 * card never fits. At most `MAX_MATCH_CARDS` ids.
 */
export const ruleFits = query({
  args: { containerId: v.string(), cardIds: v.array(v.string()) },
  returns: v.array(ruleFitValidator),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    return await fitsOf(ctx, ownerId, args.containerId, args.cardIds);
  },
});

/**
 * Which of `cardIds` fit the binder's rule, either way, in the order asked
 * (`ruleFits` without the cameo mark). Kept for a tab still running the
 * bundle from before NEO-528.
 */
export const matchingCards = query({
  args: { containerId: v.string(), cardIds: v.array(v.string()) },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    return (await fitsOf(ctx, ownerId, args.containerId, args.cardIds)).map((fit) => fit.cardId);
  },
});

const needValidator = v.object({
  card: catalogCardWithPathValidator,
  /** The collector has a copy of it in a binder somewhere (not this one). */
  held: v.boolean(),
  /** NEO-528 — the card fits the smart binder's rule only as a cameo. */
  secondary: v.optional(v.literal(true)),
});

export const needsResultValidator = v.object({
  needs: v.array(needValidator),
  /** False when the rule has no way into the catalog (see `catalogCandidates`). */
  supported: v.boolean(),
  /** True when there are more than were returned (`MAX_NEEDS`, or a walk cut short). */
  truncated: v.boolean(),
  /**
   * NEO-925 — a smart binder whose empty slots passed `MAX_NEEDS`: how many
   * there are in all (`needs` lists only the first `MAX_NEEDS`), counted off
   * the stored fits rows the same way `needs` is, and `secondaryTotal` of
   * them cameos. Absent when nothing was cut by the cap, and when the stored
   * walk itself stopped short (then the true count is unknown).
   */
  total: v.optional(v.number()),
  secondaryTotal: v.optional(v.number()),
  /**
   * NEO-401 — a smart binder whose stored fits are being (re)computed: the
   * rule was just saved. `needs` is what was stored before (nothing, for a
   * new rule) and refreshes on its own when the recompute lands.
   */
  pending: v.optional(v.boolean()),
  /**
   * NEO-410 — every recompute attempt for this smart binder failed: the
   * slots shown are the last ones stored (none, for a new rule) and the
   * screen offers "Try again" (`retryFits`).
   */
  failed: v.optional(v.boolean()),
});

/**
 * The catalog cards a binder's empty slots stand for, every one NOT in the
 * binder: for a smart binder, the cards its rule matches (a variation
 * never, and a parallel's only once the binder holds a card of it, unless
 * its `allParallels` setting shows every parallel, NEO-925); otherwise (a
 * binder sorted by checklist) the non-variation cards of each checklist it
 * holds a card from, at most `MAX_NEED_CHECKLISTS` of them. `held` says the
 * collector has the card in another binder (`ownerHeld`: null on a public
 * read, which never learns it).
 */
export async function binderNeeds(
  ctx: Ctx,
  binder: ContainerRow,
  ownerHeld: ((cardId: Id<"cardChecklist">) => Promise<boolean>) | null,
): Promise<typeof needsResultValidator.type> {
  const lines = await ctx.db
    .query("collectionCopies")
    .withIndex("by_owner_home_slot", (q) => q.eq("ownerId", binder.ownerId).eq("homeId", binder._id))
    .take(MAX_SORTED_LINES + 1);
  const here = new Set(lines.map((l) => l.cardId as string));
  const facts = new FactReader(ctx);
  const needs: Array<typeof needValidator.type> = [];
  let truncated = false;
  const take = async (card: CardRow): Promise<boolean> => {
    if (here.has(card._id as string)) return true;
    if (needs.length >= MAX_NEEDS) {
      truncated = true;
      return false;
    }
    needs.push({
      card: await facts.catalog.cardWithPath(card),
      held: ownerHeld ? await ownerHeld(card._id) : false,
    });
    return true;
  };
  const variants: Array<Id<"selectorOptions">> = [];
  for (const line of lines) {
    if (line.variantId && !variants.includes(line.variantId)) variants.push(line.variantId);
  }
  if (binder.rule) {
    // NEO-401: the rule's cards are STORED (`collectionBinderFits`, written
    // by `recomputeFits`), never walked here. This read is the binder's own
    // lines, its fits rows and the card rows of its gaps: all indexed, so
    // a write from the binder screen no longer re-runs the catalog walk and
    // rule test behind every save (NEO-392).
    const state = await ctx.db
      .query("collectionBinderFitsState")
      .withIndex("by_binder", (q) => q.eq("binderId", binder._id))
      .unique();
    // Not computed yet (a rule just saved; the recompute is scheduled): no
    // slots for a moment, said as `pending`, rather than a walk.
    if (!state) return { needs: [], supported: true, truncated: false, pending: true };
    const pending = state.pending === true;
    const failed = !pending && state.failed === true ? true : undefined;
    if (!state.supported) return { needs: [], supported: false, truncated: false, pending, failed };
    if (!state.complete) truncated = true;
    const parallel = parallelReader(ctx);
    const holds = new Set(variants.map((id) => id as string));
    // NEO-925 — the binder's `allParallels` setting turns the parallel rule
    // below off: every parallel its rule takes in shows its gaps.
    const allParallels = binder.settings?.allParallels === true;
    const fits = await ctx.db
      .query("collectionBinderFits")
      .withIndex("by_binder_order", (q) => q.eq("binderId", binder._id))
      .take(MAX_CANDIDATES);
    // NEO-925 — the slots past `MAX_NEEDS` are still counted (off the rows
    // already read, no card read), so the cover keeps its "N need" line.
    let over = 0;
    let overSecondary = 0;
    for (const fit of fits) {
      if (here.has(fit.cardId as string)) continue;
      // A set's parallels repeat its base card for card: an empty slot for
      // every one would bury the set. A parallel shows its gaps only while
      // the binder holds a card of it, as a plain binder's checklists do.
      if (!allParallels && !holds.has(fit.variantId as string) && (await parallel(fit.variantId))) continue;
      if (needs.length >= MAX_NEEDS) {
        truncated = true;
        over++;
        if (fit.secondary) overSecondary++;
        continue;
      }
      // The card itself is read live: a fits row stores which card fits,
      // never how it looks, so a card renamed or deleted in Set Builder shows
      // as it is now (a deleted one is skipped). Only the held mark is stored,
      // kept current by every copy write (`binderFits.refreshHeld`).
      const card = await ctx.db.get(fit.cardId);
      if (!card) continue;
      needs.push({
        card: await facts.catalog.cardWithPath(card),
        held: ownerHeld ? (fit.held ?? (await ownerHeld(fit.cardId))) : false,
        ...(fit.secondary ? { secondary: true as const } : {}),
      });
    }
    // The count is exact only when every stored row was read and the stored
    // walk itself was whole (`complete`).
    const counted = over > 0 && state.complete && fits.length < MAX_CANDIDATES;
    return {
      needs,
      supported: true,
      truncated,
      ...(counted
        ? { total: needs.length + over, secondaryTotal: needs.filter((n) => n.secondary).length + overSecondary }
        : {}),
      pending,
      failed,
    };
  }
  if (variants.length > MAX_NEED_CHECKLISTS) truncated = true;
  outer: for (const variantId of variants.slice(0, MAX_NEED_CHECKLISTS)) {
    const cards = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", variantId))
      .take(MAX_VARIANT_CARDS);
    for (const card of cards) {
      if (card.variationOfCardId) continue;
      if (!(await take(card))) break outer;
    }
  }
  return { needs, supported: true, truncated };
}

/** Smart binders one nightly refresh pass schedules before handing on. */
const REFRESH_BATCH = 100;
/** Seconds between two scheduled recomputes, so a pass never stacks them. */
const REFRESH_SPACING_MS = 3_000;
/** A binder's fits older than this are due for the nightly pass. */
const REFRESH_AFTER_MS = 20 * 60 * 60 * 1000;
/** Fits rows one mutation deletes: one delete per row, a small transaction (NEO-410). */
export const FITS_PAGE = 200;
/**
 * NEO-410 — fits rows one `writeFitsPage` writes. Each row costs about three
 * database calls (the held check, the stored-row lookup, the insert or
 * patch), so a page of 500 was ~1,500 calls in one transaction. One of
 * those never finished in CI ("too many system operations") and the binder
 * hung refreshing; 50 keeps each transaction small.
 */
export const FITS_WRITE_PAGE = 50;
/**
 * NEO-925 — fits pages one recompute has in flight at once. Written one at a
 * time, ~920 rows took 19 round trips of ~0.33 s (6.3 s) before the collector
 * saw "Show every parallel" land. Pages hold distinct cards and each
 * transaction stays `FITS_WRITE_PAGE` rows, so they do not conflict.
 */
export const FITS_WRITE_CONCURRENCY = 4;
/**
 * NEO-410 — a failed recompute tries again after each of these delays, then
 * gives up visibly (`markFitsFailed`): the binder is never left pending.
 */
export const FITS_RETRY_DELAYS_MS = [5_000, 30_000, 120_000, 600_000];
/**
 * NEO-410 — a binder pending longer than this is re-queued by
 * `requeueStuckFits`. Longer than a whole retry chain (about 12.6 minutes),
 * so the sweep never starts a second chain beside a live one.
 */
export const FITS_STUCK_AFTER_MS = 20 * 60 * 1000;
/** Stuck binders one `requeueStuckFits` pass re-queues. */
const REQUEUE_BATCH = 50;

const fitValidator = v.object({
  cardId: v.id("cardChecklist"),
  variantId: v.id("selectorOptions"),
  /** NEO-528 — fits only as a cameo (`collectionBinderFits.secondary`). */
  secondary: v.optional(v.literal(true)),
});

/** NEO-925 — lines of one parallel read to learn which of its cards the collector owns. */
const OWNED_LINES_PER_VARIANT = MAX_VARIANT_CARDS;

/**
 * NEO-925 — the collector's own cards of one variant: every card with a line
 * holding a copy, wherever it lives (`by_owner_set_variant`, one read per
 * variant, cached). Like `binderFits.homeMarks`, no home is left out.
 */
function ownedCardsReader(ctx: Ctx, ownerId: string) {
  type Owned = { ids: Array<Id<"cardChecklist">>; has: Set<string> };
  const cache = new Map<string, Owned>();
  return async (setId: Id<"selectorOptions">, variantId: Id<"selectorOptions">): Promise<Owned> => {
    const key = `${setId as string}/${variantId as string}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const lines = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_set_variant", (q) => q.eq("ownerId", ownerId).eq("setId", setId).eq("variantId", variantId))
      .take(OWNED_LINES_PER_VARIANT);
    const out: Owned = { ids: [], has: new Set() };
    for (const line of lines) {
      if (line.quantity < 1) continue;
      const id = ctx.db.normalizeId("cardChecklist", line.cardId);
      if (!id || out.has.has(id as string)) continue;
      out.has.add(id as string);
      out.ids.push(id);
    }
    cache.set(key, out);
    return out;
  };
}

/**
 * NEO-401 — the read half of a recompute: every catalog card the binder's
 * rule matches, in catalog order, through the same walk (`catalogCandidates`)
 * and rule test the empty-slots read used to run on every subscription.
 * A parallel the binder holds a card of is stored whole (see `binderNeeds`;
 * `binderFits.noteArrivals` recomputes when the first one arrives).
 *
 * NEO-925 — a parallel the binder holds no card of is stored only for the
 * cards the collector owns (anywhere: "Could fit" offers them), or whole
 * when the binder's `allParallels` setting is on. Those cards are deferred:
 * they keep their place in the walk, but only while there is room under
 * `MAX_CANDIDATES` once every other card is in, so a big rule drops them
 * first. Whether such a parallel SHOWS its gaps stays a display rule
 * (`binderNeeds`). Null for a binder that is gone or has no rule: its rows
 * are to be cleared.
 */
export const planFits = internalQuery({
  args: { binderId: v.id("collectionContainers") },
  returns: v.union(
    v.null(),
    v.object({
      ownerId: v.string(),
      supported: v.boolean(),
      complete: v.boolean(),
      wanted: v.array(fitValidator),
    }),
  ),
  handler: async (ctx, args) => {
    const binder = await ctx.db.get(args.binderId);
    if (!binder || !binder.rule) return null;
    const lines = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_home_slot", (q) => q.eq("ownerId", binder.ownerId).eq("homeId", binder._id))
      .take(MAX_SORTED_LINES + 1);
    const held = new Set<string>();
    for (const line of lines) if (line.variantId) held.add(line.variantId as string);
    const parallel = parallelReader(ctx);
    const allParallels = binder.settings?.allParallels === true;
    const ownedOf = ownedCardsReader(ctx, binder.ownerId);
    /** A parallel the binder holds no card of: its cards are deferred. */
    const deferredVariant = async (variantId: Id<"selectorOptions">) =>
      !held.has(variantId as string) && (await parallel(variantId));
    const filter: VariantFilter = async (variantId, setId) => {
      if (!(await deferredVariant(variantId))) return { take: "all" };
      if (allParallels) return { take: "all", deferred: true };
      const owned = await ownedOf(setId, variantId);
      return owned.ids.length > 0 ? { take: "some", cardIds: owned.ids, deferred: true } : { take: "none" };
    };
    const { list, supported } = await catalogCandidates(ctx, binder.rule, filter);
    const facts = new FactReader(ctx);
    const wanted: Array<typeof fitValidator.type> = [];
    if (supported) {
      // A player or team walk meets parallels it could not filter by
      // variant: the same test, per card, on the card's own set. The cap
      // is the walk's own there, as it always was.
      for (const id of list.cardIds) {
        const card = list.docs.get(id as string) ?? (await ctx.db.get(id));
        if (!card || card.variationOfCardId) continue;
        const variantId = card.selectorOptionId;
        if (!allParallels && (await deferredVariant(variantId))) {
          const setId = list.setOf.get(id as string) ?? (await facts.catalog.chain(variantId))?.get("setName")?._id;
          if (!setId || !(await ownedOf(setId, variantId)).has.has(card._id as string)) continue;
        }
        const fit = await facts.fit(binder.rule, card);
        if (!fit) continue;
        wanted.push({
          cardId: card._id,
          variantId,
          ...(fit === "secondary" ? { secondary: true as const } : {}),
        });
      }
    }
    return { ownerId: binder.ownerId, supported, complete: list.complete, wanted };
  },
});

/**
 * One page of a recompute's rows: each card already stored for the binder is
 * re-stamped with this generation (and its order, if it moved), each new one
 * inserted. `FITS_WRITE_PAGE` rows at most (NEO-410), so even a brand rule
 * at `MAX_CANDIDATES` is many small transactions, never one big one.
 */
export const writeFitsPage = internalMutation({
  args: {
    binderId: v.id("collectionContainers"),
    ownerId: v.string(),
    generation: v.number(),
    startOrder: v.number(),
    rows: v.array(fitValidator),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    // NEO-410: recomputes of one binder can overlap (a retry, the stuck
    // sweep, an arrival, Try again). A run whose generation a newer run has
    // already finished writes nothing, and no row is ever moved back to an
    // older generation.
    const state = await ctx.db
      .query("collectionBinderFitsState")
      .withIndex("by_binder", (q) => q.eq("binderId", args.binderId))
      .unique();
    if ((state?.generation ?? 0) >= args.generation) return null;
    // The `held` and (NEO-925) `owned` marks are built HERE, off the save
    // path, so neither the slots read nor "Could fit" looks up the
    // collector's other homes per card (NEO-392).
    const marksOf = homeMarks(ctx, args.ownerId);
    for (const [i, fit] of args.rows.entries()) {
      const order = args.startOrder + i;
      const marks = await marksOf(fit.cardId, args.binderId);
      const row = await ctx.db
        .query("collectionBinderFits")
        .withIndex("by_binder_card", (q) => q.eq("binderId", args.binderId).eq("cardId", fit.cardId))
        .unique();
      if (!row) {
        await ctx.db.insert("collectionBinderFits", {
          ownerId: args.ownerId,
          binderId: args.binderId,
          cardId: fit.cardId,
          variantId: fit.variantId,
          order,
          generation: args.generation,
          held: marks.held,
          owned: marks.owned,
          ...(fit.secondary ? { secondary: true as const } : {}),
        });
      } else if (row.generation <= args.generation) {
        // `secondary` is passed even when absent, so a card that now fits on
        // its own players loses the cameo mark (NEO-528).
        await ctx.db.patch(row._id, {
          order,
          variantId: fit.variantId,
          generation: args.generation,
          held: marks.held,
          owned: marks.owned,
          secondary: fit.secondary,
        });
      }
    }
    return null;
  },
});

/**
 * The end of a recompute: delete up to `FITS_PAGE` rows of an older
 * generation (what the rule no longer matches), and once none are left write
 * the binder's state. `more` asks to be called again.
 */
export const finishFits = internalMutation({
  args: {
    binderId: v.id("collectionContainers"),
    ownerId: v.string(),
    generation: v.number(),
    supported: v.boolean(),
    complete: v.boolean(),
    count: v.number(),
  },
  returns: v.object({ more: v.boolean() }),
  handler: async (ctx, args) => {
    const state = await ctx.db
      .query("collectionBinderFitsState")
      .withIndex("by_binder", (q) => q.eq("binderId", args.binderId))
      .unique();
    // NEO-410: a newer run already finished; this one's rows are its own
    // business no longer (that run's sweep removed or re-stamped them).
    if ((state?.generation ?? 0) >= args.generation) return { more: false };
    // Only OLDER generations go: a newer run still writing keeps its rows.
    const stale = await ctx.db
      .query("collectionBinderFits")
      .withIndex("by_binder_order", (q) => q.eq("binderId", args.binderId))
      .filter((q) => q.lt(q.field("generation"), args.generation))
      .take(FITS_PAGE);
    for (const row of stale) await ctx.db.delete(row._id);
    if (stale.length === FITS_PAGE) return { more: true };
    // A run claimed after this one is still on its way: its spell stays
    // pending (so the stuck sweep still covers it) and it writes the state.
    const superseded = (state?.nextGeneration ?? args.generation) > args.generation;
    const next = {
      ownerId: args.ownerId,
      binderId: args.binderId,
      computedAt: Date.now(),
      supported: args.supported,
      complete: args.complete,
      count: args.count,
      ...(superseded ? {} : { pending: undefined, pendingSince: undefined, failed: undefined }),
      generation: args.generation,
    };
    if (state) await ctx.db.patch(state._id, next);
    else await ctx.db.insert("collectionBinderFitsState", next);
    return { more: false };
  },
});

/**
 * A binder that is gone or has no rule any more: its fits rows go, a page at
 * a time, then its state. `more` asks to be called again.
 */
export const clearFits = internalMutation({
  args: { binderId: v.id("collectionContainers") },
  returns: v.object({ more: v.boolean() }),
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("collectionBinderFits")
      .withIndex("by_binder_order", (q) => q.eq("binderId", args.binderId))
      .take(FITS_PAGE);
    for (const row of rows) await ctx.db.delete(row._id);
    if (rows.length === FITS_PAGE) return { more: true };
    const state = await ctx.db
      .query("collectionBinderFitsState")
      .withIndex("by_binder", (q) => q.eq("binderId", args.binderId))
      .unique();
    if (state) await ctx.db.delete(state._id);
    return { more: false };
  },
});

/**
 * NEO-401 — recompute one smart binder's stored fits: plan (one read), write
 * the rows in pages under a new generation, sweep the older generation, write
 * the state. An action so that no single transaction carries the whole list;
 * each step is bounded by `FITS_PAGE`. Scheduled by `scheduleFits` (a rule
 * saved or taken off, a binder removed, NEO-925 its `allParallels` setting
 * changed), by `binderFits.noteArrivals` (a parallel the binder did not hold
 * arrives) and by `refreshStaleFits`
 * (nightly, so new catalog cards are slotted in). Diffed against what is
 * stored, so a pass on an unchanged catalog changes no row's id or order.
 */
export const recomputeFits = internalAction({
  args: {
    binderId: v.id("collectionContainers"),
    /** NEO-410 — 1 for a first run; each retry after a failure counts up. */
    attempt: v.optional(v.number()),
    /**
     * NEO-410 — the `pendingSince` of the pending spell this chain serves
     * (`scheduleFits`, `requeueStuckFits`). Only that spell's chain may mark
     * the binder failed; a nightly or arrival recompute carries none.
     */
    since: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const attempt = args.attempt ?? 1;
    try {
      await recompute(ctx, args.binderId);
    } catch (error) {
      // NEO-410: a recompute that throws (a page that hit Convex's limits, a
      // conflict that ran out of retries) must never leave the binder
      // pending. Every page is keyed by generation and card, so running the
      // whole recompute again from a fresh plan is safe.
      const retryIn = FITS_RETRY_DELAYS_MS[attempt - 1];
      console.error(
        JSON.stringify({
          msg: "binder_fits_recompute_failed",
          binderId: args.binderId,
          attempt,
          retryInMs: retryIn ?? null,
          error: (error instanceof Error ? error.message : String(error)).slice(0, 500),
        }),
      );
      if (retryIn !== undefined) {
        await ctx.scheduler.runAfter(retryIn, internal.binderRules.recomputeFits, {
          binderId: args.binderId,
          attempt: attempt + 1,
          since: args.since,
        });
      } else if (args.since !== undefined) {
        await ctx.runMutation(internal.binderRules.markFitsFailed, { binderId: args.binderId, since: args.since });
      }
    }
    return null;
  },
});

/**
 * NEO-410 — claim the generation a recompute writes: one past every
 * generation stored or claimed before, so two overlapping runs never share
 * one (a query cannot claim; `planFits` used to pick stored + 1).
 */
export const claimFitsGeneration = internalMutation({
  args: { binderId: v.id("collectionContainers") },
  returns: v.number(),
  handler: async (ctx, args) => {
    const state = await ctx.db
      .query("collectionBinderFitsState")
      .withIndex("by_binder", (q) => q.eq("binderId", args.binderId))
      .unique();
    const generation = Math.max(state?.generation ?? 0, state?.nextGeneration ?? 0) + 1;
    if (state) await ctx.db.patch(state._id, { nextGeneration: generation });
    return generation;
  },
});

/** One recompute: plan, the pages, the sweep and the state (see `recomputeFits`). */
async function recompute(ctx: ActionCtx, binderId: Id<"collectionContainers">): Promise<void> {
  const plan = await ctx.runQuery(internal.binderRules.planFits, { binderId });
  if (!plan) {
    let more = true;
    while (more) ({ more } = await ctx.runMutation(internal.binderRules.clearFits, { binderId }));
    return;
  }
  const generation = await ctx.runMutation(internal.binderRules.claimFitsGeneration, { binderId });
  // NEO-925: pages go through a bounded pool. A page holds cards no other page
  // holds (`Candidates.seen` lists each card once), so no page reads what
  // another writes. After one fails no new page starts; the ones in flight
  // finish, then the first error is thrown so the retry chain runs unchanged,
  // and `finishFits` below runs only once every page has landed.
  const starts: number[] = [];
  for (let start = 0; start < plan.wanted.length; start += FITS_WRITE_PAGE) starts.push(start);
  let next = 0;
  let failed = false;
  const lane = async () => {
    while (!failed && next < starts.length) {
      const start = starts[next++];
      try {
        await ctx.runMutation(internal.binderRules.writeFitsPage, {
          binderId,
          ownerId: plan.ownerId,
          generation,
          startOrder: start,
          rows: plan.wanted.slice(start, start + FITS_WRITE_PAGE),
        });
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  const settled = await Promise.allSettled(
    Array.from({ length: Math.min(FITS_WRITE_CONCURRENCY, starts.length) }, lane),
  );
  for (const result of settled) if (result.status === "rejected") throw result.reason;
  let more = true;
  while (more) {
    ({ more } = await ctx.runMutation(internal.binderRules.finishFits, {
      binderId,
      ownerId: plan.ownerId,
      generation,
      supported: plan.supported,
      complete: plan.complete,
      count: plan.wanted.length,
    }));
  }
}

/**
 * NEO-410 — every attempt of a recompute failed: stop saying "pending" and
 * say "failed", so the binder offers "Try again" instead of waiting forever.
 * The stored rows (the previous rule's, or none) stay as they were. Only the
 * chain of the binder's current pending spell (`since`) may do this: a chain
 * a newer save or the sweep has replaced, or one for a binder that is not
 * pending (a nightly refresh over good fits), changes nothing.
 */
export const markFitsFailed = internalMutation({
  args: { binderId: v.id("collectionContainers"), since: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await ctx.db
      .query("collectionBinderFitsState")
      .withIndex("by_binder", (q) => q.eq("binderId", args.binderId))
      .unique();
    if (state?.pending === true && state.pendingSince === args.since) await ctx.db.patch(state._id, { pending: undefined, pendingSince: undefined, failed: true });
    return null;
  },
});

/**
 * NEO-410 — the safety net under `recomputeFits`' own retries: a recompute
 * Convex never finished at all (a deploy or restart mid-run drops an action
 * without an error to catch) leaves its binder pending. Every pass re-queues
 * the binders pending longer than `FITS_STUCK_AFTER_MS`, oldest first, and
 * re-stamps `pendingSince` so the next pass waits again. `crons.ts`.
 */
export const requeueStuckFits = internalMutation({
  args: {},
  returns: v.object({ requeued: v.number() }),
  handler: async (ctx) => {
    const now = Date.now();
    const stuck = await ctx.db
      .query("collectionBinderFitsState")
      .withIndex("by_pending_since", (q) => q.gt("pendingSince", 0).lt("pendingSince", now - FITS_STUCK_AFTER_MS))
      .take(REQUEUE_BATCH);
    for (const [i, state] of stuck.entries()) {
      await ctx.db.patch(state._id, { pendingSince: now });
      await ctx.scheduler.runAfter(i * REFRESH_SPACING_MS, internal.binderRules.recomputeFits, {
        binderId: state.binderId,
        since: now,
      });
    }
    return { requeued: stuck.length };
  },
});

/**
 * NEO-410 — "Try again" on a smart binder whose recompute failed. A no-op
 * unless the last recompute did fail: a binder already pending (or fine)
 * schedules nothing, so repeated taps can't stack recomputes.
 */
export const retryFits = mutation({
  args: { containerId: v.id("collectionContainers") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const binder = await ownSmartBinder(ctx, ownerId, args.containerId);
    const state = await ctx.db
      .query("collectionBinderFitsState")
      .withIndex("by_binder", (q) => q.eq("binderId", binder._id))
      .unique();
    if (state?.failed !== true || state.pending === true) return null;
    await scheduleFits(ctx, ownerId, binder._id);
    return null;
  },
});

/**
 * A rule was saved, taken off, or its binder removed: schedule the recompute
 * (which clears the rows when there is no rule to serve) and mark the state
 * pending, so the save returns at once and the screen's slots say they are
 * refreshing. Nothing heavy runs in the user's own mutation.
 */
export async function scheduleFits(ctx: MutationCtx, ownerId: string, binderId: Id<"collectionContainers">): Promise<void> {
  const state = await ctx.db
    .query("collectionBinderFitsState")
    .withIndex("by_binder", (q) => q.eq("binderId", binderId))
    .unique();
  const pendingSince = Date.now();
  if (state) await ctx.db.patch(state._id, { pending: true, pendingSince, failed: undefined });
  else {
    await ctx.db.insert("collectionBinderFitsState", {
      ownerId,
      binderId,
      computedAt: 0,
      supported: true,
      complete: true,
      count: 0,
      pending: true,
      pendingSince,
    });
  }
  await ctx.scheduler.runAfter(0, internal.binderRules.recomputeFits, { binderId, since: pendingSince });
}

/**
 * The nightly pass (`crons.ts`): every smart binder whose fits are older
 * than `REFRESH_AFTER_MS`, oldest first, `REFRESH_BATCH` at a time, each
 * recompute `REFRESH_SPACING_MS` after the last; a full batch hands on to
 * another pass after it. This is how a card added to the catalog after the
 * rule was saved reaches the binder's empty slots.
 */
export const refreshStaleFits = internalMutation({
  args: {},
  returns: v.object({ scheduled: v.number(), more: v.boolean() }),
  handler: async (ctx) => {
    const due = await ctx.db
      .query("collectionBinderFitsState")
      .withIndex("by_computed", (q) => q.lt("computedAt", Date.now() - REFRESH_AFTER_MS))
      .take(REFRESH_BATCH + 1);
    const batch = due.slice(0, REFRESH_BATCH);
    const now = Date.now();
    for (const [i, state] of batch.entries()) {
      // Stamped when scheduled, not when run: a pass that hands on must not
      // select these again, and a recompute that fails must not be re-queued
      // every night.
      await ctx.db.patch(state._id, { computedAt: now });
      await ctx.scheduler.runAfter(i * REFRESH_SPACING_MS, internal.binderRules.recomputeFits, {
        binderId: state.binderId,
      });
    }
    const more = due.length > REFRESH_BATCH;
    if (more) {
      await ctx.scheduler.runAfter((batch.length + 1) * REFRESH_SPACING_MS, internal.binderRules.refreshStaleFits, {});
    }
    return { scheduled: batch.length, more };
  },
});

/**
 * Does the owner hold `cardId` in a binder (any but `except`)? Cached per
 * call. A smart binder's slots carry the answer on their fits rows
 * (`binderFits.heldReader`, stored by `writeFitsPage`); this is the live
 * read for a plain binder's checklist gaps.
 */
function heldInBinders(ctx: Ctx, ownerId: string, except: Id<"collectionContainers">) {
  const held = heldReader(ctx, ownerId);
  return (cardId: Id<"cardChecklist">) => held(cardId, except);
}

/** The caller's binder's empty slots (see `binderNeeds`). Empty for anything else. */
export const needs = query({
  args: { containerId: v.string() },
  returns: needsResultValidator,
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const binder = await ownBinder(ctx, ownerId, args.containerId);
    if (!binder) return { needs: [], supported: true, truncated: false };
    return await binderNeeds(ctx, binder, heldInBinders(ctx, ownerId, binder._id));
  },
});

/** NEO-528 — a Find cards copy, marked `secondary` when its card fits only as a cameo. */
export const foundCopyValidator = v.object({
  ...copyValidator.fields,
  secondary: v.optional(v.literal(true)),
});

/**
 * "Find cards for this binder": the caller's copies that fit the rule and
 * live anywhere but this binder (Main, another binder, a box), a page of
 * their collection at a time in card order. A page reads up to
 * `MAX_FIND_PAGE` copies and returns the ones that fit, so a page may hold
 * none while more remain: keep loading until `isDone`. A declined card is
 * left out; a private card (NEO-361) never fits. Empty for a binder without
 * a rule.
 *
 * NEO-925 — with the binder's `extraCopies` setting off (the default), a card
 * already filed here is left out too: the binder wants one copy (Jason,
 * 2026-12-21: "some only want one copy"). On, every other copy is offered.
 */
export const findCards = query({
  args: { containerId: v.string(), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(foundCopyValidator),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const binder = await ownBinder(ctx, ownerId, args.containerId);
    if (!binder?.rule) return { page: [], isDone: true, continueCursor: "" };
    const rule = binder.rule;
    const declined = await declinedIds(ctx, ownerId, binder._id);
    const result = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId))
      .paginate({
        ...args.paginationOpts,
        numItems: Math.max(1, Math.min(Math.floor(args.paginationOpts.numItems), MAX_FIND_PAGE)),
      });
    const facts = new FactReader(ctx);
    const verdicts = new Map<string, RuleFit | null>();
    const homes = new Map<string, ContainerRow | null>();
    const extraCopies = binder.settings?.extraCopies === true;
    const filedHere = new Map<string, boolean>();
    const page: Array<typeof foundCopyValidator.type> = [];
    for (const line of result.page) {
      if (line.homeId === binder._id || line.quantity < 1) continue;
      const cardKey = line.cardId as string;
      if (declined.has(cardKey)) continue;
      const homeKey = line.homeId as string;
      if (!homes.has(homeKey)) homes.set(homeKey, await ctx.db.get(line.homeId));
      const home = homes.get(homeKey);
      if (!home || home.system === "want" || home.system === "trade") continue;
      if (!verdicts.has(cardKey)) {
        const id = ctx.db.normalizeId("cardChecklist", cardKey);
        const card = id ? await ctx.db.get(id) : null;
        verdicts.set(cardKey, card ? await facts.fit(rule, card) : null);
      }
      const fit = verdicts.get(cardKey);
      if (!fit) continue;
      if (!extraCopies) {
        if (!filedHere.has(cardKey)) filedHere.set(cardKey, await isFiledIn(ctx, ownerId, line.cardId, binder._id));
        if (filedHere.get(cardKey)) continue;
      }
      page.push({ ...copyOut(line), ...(fit === "secondary" ? { secondary: true as const } : {}) });
    }
    return { ...result, page };
  },
});

/** NEO-925 — does the binder hold a copy of the card? One read of the card's lines. */
async function isFiledIn(
  ctx: Ctx,
  ownerId: string,
  cardId: Doc<"collectionCopies">["cardId"],
  binderId: Id<"collectionContainers">,
): Promise<boolean> {
  const lines = await ctx.db
    .query("collectionCopies")
    .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", cardId))
    .take(MAX_LINES_PER_CARD);
  return lines.some((line) => line.homeId === binderId && line.quantity >= 1);
}

/**
 * NEO-925 — the owner's smart binders, in the order the binder desk lists
 * them (the order they were made). At most `MAX_CONTAINERS` rows read.
 */
async function ownSmartBinders(ctx: Ctx, ownerId: string): Promise<ContainerRow[]> {
  const rows = await ctx.db
    .query("collectionContainers")
    .withIndex("by_owner_and_system", (q) => q.eq("ownerId", ownerId).eq("system", undefined))
    .take(MAX_CONTAINERS);
  return rows.filter((row) => row.kind === "binder" && row.rule !== undefined);
}

/** NEO-925 — one smart binder a card fits, and how (`RuleFit`). */
export type BinderFit = { binder: ContainerRow; fit: RuleFit };

/**
 * NEO-925 — the one matcher behind "which smart binders does this card
 * fit": each card's facts are read once (twice at most, with and without
 * cameos) and tested against every binder's rule (`ruleFit`), the same test
 * `FactReader.fit` runs for one binder. Keyed by card id; a card that fits
 * none has an empty list. A variation is tested like any card. Serves Add
 * cards (`smartBindersFor`) and the owned-parallel upkeep (`pickOwnedFits`).
 */
export async function fitsAcrossBinders(
  ctx: Ctx,
  binders: ReadonlyArray<ContainerRow>,
  cards: ReadonlyArray<CardRow>,
): Promise<Map<string, BinderFit[]>> {
  const reader = new FactReader(ctx);
  const out = new Map<string, BinderFit[]>();
  for (const card of cards) {
    let plain: CardFacts | undefined;
    let withCameos: CardFacts | undefined;
    const fits: BinderFit[] = [];
    for (const binder of binders) {
      if (!binder.rule) continue;
      const rule = binder.rule as StoredRule;
      const facts =
        rule.secondaryPlayers === true
          ? (withCameos ??= await reader.facts(card, { cameos: true }))
          : (plain ??= await reader.facts(card, { cameos: false }));
      const fit = ruleFit(rule, facts);
      if (fit) fits.push({ binder, fit });
    }
    out.set(card._id as string, fits);
  }
  return out;
}

export const suggestedBinderValidator = v.object({
  id: v.id("collectionContainers"),
  name: v.string(),
  /** The card fits this binder only as a cameo (NEO-528). */
  secondary: v.optional(v.literal(true)),
});

/**
 * NEO-925 — declines `smartBindersFor` reads in one go: the caller's whole
 * list across every binder (one index range, at most this many documents).
 * A binder holds at most `MAX_DECLINES`, so most collectors fit in one read.
 */
const SUGGEST_DECLINES_READ = MAX_DECLINES;

/**
 * NEO-925 — "is this card declined for this binder", for one
 * `smartBindersFor` read. The caller's declines are read once, on the first
 * question, so the cost no longer grows cards × binders. Only past
 * `SUGGEST_DECLINES_READ` declines does it read per card instead: one range
 * on `by_owner_card` (a card has at most one decline per binder, so
 * `MAX_CONTAINERS` + 1 rows bound it), kept for the rest of the read.
 */
function declineReader(ctx: Ctx, ownerId: string) {
  let all: Set<string> | null | undefined;
  const byCard = new Map<string, Set<string>>();
  return async (binderId: Id<"collectionContainers">, cardId: Id<"cardChecklist">): Promise<boolean> => {
    if (all === undefined) {
      const rows = await ctx.db
        .query("collectionBinderDeclines")
        .withIndex("by_owner_binder_card", (q) => q.eq("ownerId", ownerId))
        .take(SUGGEST_DECLINES_READ + 1);
      all = rows.length > SUGGEST_DECLINES_READ ? null : new Set(rows.map((r) => `${r.binderId}|${r.cardId}`));
    }
    if (all) return all.has(`${binderId}|${cardId}`);
    let binderIds = byCard.get(cardId as string);
    if (!binderIds) {
      const rows = await ctx.db
        .query("collectionBinderDeclines")
        .withIndex("by_owner_card", (q) => q.eq("ownerId", ownerId).eq("cardId", cardId))
        .take(MAX_CONTAINERS + 1);
      binderIds = new Set(rows.map((r) => r.binderId as string));
      byCard.set(cardId as string, binderIds);
    }
    return binderIds.has(binderId as string);
  };
}

export const smartBindersForValidator = v.array(
  v.object({ cardId: v.id("cardChecklist"), binders: v.array(suggestedBinderValidator) }),
);

/**
 * NEO-925 — the Add cards "Fits" suggestions: for each card asked (repeats
 * dropped, in the order asked), every smart binder of the caller's whose rule
 * takes it in (Jason, 2026-12-21: show them all), sorted by binder name,
 * case-insensitive, ties by id (Jason, 2026-12-21: "Alphabetical"). Left out: `exceptHomeId` (the run's own home), a binder the card is
 * declined for, and, unless the binder's `extraCopies` setting is on, a
 * binder that already holds a copy of it. Read once per card by the screen,
 * never subscribed. At most `MAX_SUGGEST_CARDS` ids; only the caller's own
 * binders are ever read.
 */
export const smartBindersFor = query({
  args: {
    cardIds: v.array(v.id("cardChecklist")),
    exceptHomeId: v.optional(v.id("collectionContainers")),
  },
  returns: smartBindersForValidator,
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    if (args.cardIds.length > MAX_SUGGEST_CARDS) {
      refuse(COLLECTION_ERRORS.invalid, `At most ${MAX_SUGGEST_CARDS} cards per call.`);
    }
    const ids = [...new Set(args.cardIds)];
    const binders = (await ownSmartBinders(ctx, ownerId)).filter((b) => b._id !== args.exceptHomeId);
    const cards: CardRow[] = [];
    for (const id of ids) {
      const card = await ctx.db.get(id);
      if (card) cards.push(card);
    }
    const fits = await fitsAcrossBinders(ctx, binders, cards);
    const isDeclined = declineReader(ctx, ownerId);
    const out: Array<{ cardId: Id<"cardChecklist">; binders: Array<typeof suggestedBinderValidator.type> }> = [];
    for (const cardId of ids) {
      const fitting = fits.get(cardId as string) ?? [];
      const listed: Array<typeof suggestedBinderValidator.type> = [];
      let filedIn: Set<string> | null = null;
      for (const { binder, fit } of fitting) {
        if (binder.settings?.extraCopies !== true) {
          if (!filedIn) {
            const lines = await ctx.db
              .query("collectionCopies")
              .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", cardId))
              .take(MAX_LINES_PER_CARD);
            filedIn = new Set(lines.filter((l) => l.quantity >= 1).map((l) => l.homeId as string));
          }
          if (filedIn.has(binder._id as string)) continue;
        }
        if (await isDeclined(binder._id, cardId)) continue;
        listed.push({ id: binder._id, name: binder.name, ...(fit === "secondary" ? { secondary: true as const } : {}) });
      }
      listed.sort(
        (a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
          (a.id as string).localeCompare(b.id as string),
      );
      out.push({ cardId, binders: listed });
    }
    return out;
  },
});

const ownedFitValidator = v.object({
  binderId: v.id("collectionContainers"),
  cardId: v.id("cardChecklist"),
  variantId: v.id("selectorOptions"),
  secondary: v.optional(v.literal(true)),
});

/**
 * NEO-925 — the read half of `fitOwnedCards`: each (smart binder, card) pair
 * where the binder's rule takes the card in and the binder does not store
 * it yet. A binder whose fits were never computed or whose rule has no way
 * into the catalog (`supported: false`) stores nothing, and a variation is
 * never stored (as `planFits`).
 */
export const pickOwnedFits = internalQuery({
  args: { ownerId: v.string(), cardIds: v.array(v.id("cardChecklist")) },
  returns: v.array(ownedFitValidator),
  handler: async (ctx, args) => {
    const binders: ContainerRow[] = [];
    for (const binder of await ownSmartBinders(ctx, args.ownerId)) {
      const state = await ctx.db
        .query("collectionBinderFitsState")
        .withIndex("by_binder", (q) => q.eq("binderId", binder._id))
        .unique();
      if (state?.supported) binders.push(binder);
    }
    if (binders.length === 0) return [];
    const cards: CardRow[] = [];
    for (const id of [...new Set(args.cardIds)].slice(0, MAX_OWNED_FIT_CARDS)) {
      const card = await ctx.db.get(id);
      if (card && !card.variationOfCardId) cards.push(card);
    }
    const fits = await fitsAcrossBinders(ctx, binders, cards);
    const out: Array<typeof ownedFitValidator.type> = [];
    for (const card of cards) {
      const fitting = fits.get(card._id as string) ?? [];
      if (fitting.length === 0) continue;
      const stored = await ctx.db
        .query("collectionBinderFits")
        .withIndex("by_owner_card", (q) => q.eq("ownerId", args.ownerId).eq("cardId", card._id))
        .take(MAX_CONTAINERS);
      const storedIn = new Set(stored.map((row) => row.binderId as string));
      for (const { binder, fit } of fitting) {
        if (storedIn.has(binder._id as string)) continue;
        out.push({
          binderId: binder._id,
          cardId: card._id,
          variantId: card.selectorOptionId,
          ...(fit === "secondary" ? { secondary: true as const } : {}),
        });
      }
    }
    return out;
  },
});

/**
 * NEO-925 — the write half of `fitOwnedCards`: one fits row, at the end of
 * the binder's order, with its marks. Point reads only (the binder, the
 * card's row, the state, the last row), so it never contends with a save.
 * Stamped with the newest generation stored or claimed, so a recompute
 * already running keeps it; the nightly pass puts it back in catalog order.
 * Nothing when the binder is not the owner's smart binder, the row exists,
 * or the binder's fits are gone or unsupported.
 */
export const insertOwnedFit = internalMutation({
  args: { ownerId: v.string(), ...ownedFitValidator.fields },
  returns: v.null(),
  handler: async (ctx, args) => {
    // Only the owner's own smart binder takes a row (the pick read it, but trust nothing passed in).
    const binder = await ctx.db.get(args.binderId);
    if (binder?.ownerId !== args.ownerId || binder.kind !== "binder" || !binder.rule) return null;
    const existing = await ctx.db
      .query("collectionBinderFits")
      .withIndex("by_binder_card", (q) => q.eq("binderId", args.binderId).eq("cardId", args.cardId))
      .first();
    if (existing) return null;
    const state = await ctx.db
      .query("collectionBinderFitsState")
      .withIndex("by_binder", (q) => q.eq("binderId", args.binderId))
      .unique();
    if (!state?.supported) return null;
    const last = await ctx.db
      .query("collectionBinderFits")
      .withIndex("by_binder_order", (q) => q.eq("binderId", args.binderId))
      .order("desc")
      .first();
    const marks = await homeMarks(ctx, args.ownerId)(args.cardId, args.binderId);
    await ctx.db.insert("collectionBinderFits", {
      ownerId: args.ownerId,
      binderId: args.binderId,
      cardId: args.cardId,
      variantId: args.variantId,
      order: (last?.order ?? -1) + 1,
      generation: Math.max(state.generation ?? 0, state.nextGeneration ?? 0),
      held: marks.held,
      owned: marks.owned,
      ...(args.secondary ? { secondary: true as const } : {}),
    });
    return null;
  },
});

/**
 * NEO-925 — a new copy of a parallel card (`binderFits.noteArrivals`): each
 * of the owner's smart binders whose rule takes the card in stores it now
 * (`planFits` stores the parallel cards the collector owns), so "Could fit"
 * can offer it before the nightly pass. Never a full recompute: a pick, then
 * one small insert per pair.
 */
export const fitOwnedCards = internalAction({
  args: { ownerId: v.string(), cardIds: v.array(v.id("cardChecklist")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const pairs = await ctx.runQuery(internal.binderRules.pickOwnedFits, args);
    for (const pair of pairs) {
      await ctx.runMutation(internal.binderRules.insertOwnedFit, { ownerId: args.ownerId, ...pair });
    }
    return null;
  },
});

/**
 * The cards declined for this binder, newest decline first, each with the
 * caller's copies of it (up to ten lines, wherever they live) so one can be
 * pulled back in.
 */
export const declined = query({
  args: { containerId: v.string() },
  returns: v.array(v.object({ cardId: v.id("cardChecklist"), copies: v.array(copyValidator) })),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const binder = await ownBinder(ctx, ownerId, args.containerId);
    if (!binder) return [];
    const rows = await ctx.db
      .query("collectionBinderDeclines")
      .withIndex("by_owner_binder_card", (q) => q.eq("ownerId", ownerId).eq("binderId", binder._id))
      .take(MAX_DECLINES);
    rows.sort((a, b) => b.declinedAt - a.declinedAt);
    const out = [];
    for (const row of rows) {
      // A card that left the catalog is no choice to make (the wipe leaves the row).
      if (!(await ctx.db.get(row.cardId))) continue;
      const lines = await ctx.db
        .query("collectionCopies")
        .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", row.cardId))
        .take(DECLINED_LINES_PER_CARD);
      out.push({ cardId: row.cardId, copies: lines.map(copyOut) });
    }
    return out;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// Writes
// ───────────────────────────────────────────────────────────────────────────

async function ownSmartBinder(ctx: MutationCtx, ownerId: string, containerId: Id<"collectionContainers">) {
  const row = await ctx.db.get(containerId);
  if (!row || row.ownerId !== ownerId) {
    refuse(COLLECTION_ERRORS.notFound, "That binder isn't in your collection.");
  }
  if (!row.rule) refuse(COLLECTION_ERRORS.invalid, `${row.name} has no rule, so there's nothing to decline.`);
  return row;
}

/** Leave a card out of this binder's Find cards. Idempotent. */
export const decline = mutation({
  args: { containerId: v.id("collectionContainers"), cardId: v.id("cardChecklist") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const binder = await ownSmartBinder(ctx, ownerId, args.containerId);
    const existing = await ctx.db
      .query("collectionBinderDeclines")
      .withIndex("by_owner_binder_card", (q) =>
        q.eq("ownerId", ownerId).eq("binderId", binder._id).eq("cardId", args.cardId),
      )
      .first();
    if (existing) return null;
    const count = await ctx.db
      .query("collectionBinderDeclines")
      .withIndex("by_owner_binder_card", (q) => q.eq("ownerId", ownerId).eq("binderId", binder._id))
      .take(MAX_DECLINES);
    if (count.length >= MAX_DECLINES) {
      refuse(COLLECTION_ERRORS.limit, `${binder.name} has ${MAX_DECLINES} declined cards already. Pull some back in first.`);
    }
    await ctx.db.insert("collectionBinderDeclines", {
      ownerId,
      binderId: binder._id,
      cardId: args.cardId,
      declinedAt: Date.now(),
    });
    return null;
  },
});

/** Pull a declined card back into this binder's Find cards. Idempotent. */
export const undecline = mutation({
  args: { containerId: v.id("collectionContainers"), cardId: v.id("cardChecklist") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const rows = await ctx.db
      .query("collectionBinderDeclines")
      .withIndex("by_owner_binder_card", (q) =>
        q.eq("ownerId", ownerId).eq("binderId", args.containerId).eq("cardId", args.cardId),
      )
      .take(2);
    for (const row of rows) await ctx.db.delete(row._id);
    return null;
  },
});

/** Every decline of a binder, gone (its rule was taken off, or it was deleted). */
export async function forgetDeclines(
  ctx: MutationCtx,
  ownerId: string,
  binderId: Id<"collectionContainers">,
): Promise<void> {
  const rows = await ctx.db
    .query("collectionBinderDeclines")
    .withIndex("by_owner_binder_card", (q) => q.eq("ownerId", ownerId).eq("binderId", binderId))
    .take(MAX_DECLINES);
  for (const row of rows) await ctx.db.delete(row._id);
}

/** Years one brand lookup walks, and brands it reads under each. */
const MAX_BRAND_YEARS = 200;
const MAX_BRANDS_PER_YEAR = 100;

/**
 * A sport's brands for the rule builder: NB keeps a brand row per year
 * ("Topps" under 1986, "Topps" under 2024), so a brand line names every
 * year's row of the brand. Grouped by the row's own NB name, folded for
 * case; the rule then stores the ids, never the name.
 */
export const brandsOfSport = query({
  args: { sportId: v.id("selectorOptions") },
  returns: v.array(v.object({ name: v.string(), ids: v.array(v.id("selectorOptions")) })),
  handler: async (ctx, { sportId }) => {
    await requireSignedIn(ctx);
    const sport = await ctx.db.get(sportId);
    if (!sport || sport.level !== "sport") return [];
    const years = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) => q.eq("level", "year").eq("parentId", sportId))
      .take(MAX_BRAND_YEARS);
    const byName = new Map<string, { name: string; ids: Id<"selectorOptions">[] }>();
    for (const year of years) {
      const brands = await ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) => q.eq("level", "manufacturer").eq("parentId", year._id))
        .take(MAX_BRANDS_PER_YEAR);
      for (const brand of brands) {
        // NEO-527: the year's brand-unknown row (by its flag, never its name)
        // is not a brand a collector can pick.
        if (brand.metadata?.isBrandUnknown === true) continue;
        const key = brand.value.trim().toLowerCase();
        const group = byName.get(key);
        if (group) group.ids.push(brand._id);
        else byName.set(key, { name: brand.value.trim(), ids: [brand._id] });
      }
    }
    return [...byName.values()]
      .map((g) => ({ name: g.name, ids: g.ids.slice(0, MAX_RULE_IDS) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});
