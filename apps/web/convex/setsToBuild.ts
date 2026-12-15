/**
 * NEO-780 — "Sets to build": the live list of this year's sets that carry a BSC
 * id whose Base has no BSC-linked card.
 *
 * Jason, verbatim: "For every set that is already linked check to see if the
 * first card in Base is linked to BSC, if it is not then add it to the list."
 *
 * ## Live, nothing stored
 *
 * Read from the catalogue every time (the admin screens read it once on mount,
 * they do not subscribe). A set leaves the list the moment its Base's first
 * card carries a BSC ref, so no flag, queue or answer is kept (invariant 9).
 *
 * ## The rule
 *
 *   - Scope: `setName` rows under a `year` row of the CURRENT UTC year (the
 *     year row's value is read with `parseYear`, so "2026-27" counts as 2026),
 *     under a `sport` row that carries a BSC id.
 *   - A set is listed when it carries a BSC id AND the one Base card probed
 *     has no BSC link. Jason, 2026-12-10: "any one card" from the Base is
 *     enough, so the probe is whichever Base card `by_selector_option` returns
 *     first (`.first()`); no ordering, no full Base read.
 *   - A Base with no cards has no linked card, so it is listed. A set with
 *     SEVERAL Base rows has no single Base to read and is not listed (nothing
 *     is guessed).
 *   - A set with no Base (NEO-791, Jason, 2026-12-10: "yes the wizard should
 *     accept them", and any ONE card is enough) is listed unless one card
 *     under it carries a BSC ref: the probe is the first card of the first
 *     insert or parallel row that has cards (`noBaseHasLinkedCard`, bounded).
 *   - The optional `sportId` argument lists one sport's sets only (NEO-791,
 *     Jason: "we need to add a sport filter to that screen"). The walk skips
 *     every other sport before the 50-row cap, so the count and the cap are
 *     the sport's own. `sports` is every BSC-carrying sport, A-Z, whatever
 *     the filter, so the screen's select always lists them all.
 *   - The door (which link a row shows) is NOT part of this list: it is its own
 *     query, `setsToBuildDoor`, one set at a time, because the wizard's
 *     eligibility can probe up to `LINK_PROBE_CARD_BUDGET` cards per set and
 *     fifty of those in one query would blow Convex's per-query read limit.
 *
 * ## Read cost
 *
 * Every read goes through `by_level` / `by_level_and_parent` /
 * `by_selector_option` (no new index). Rough shape per call: sports (a dozen)
 * + that sport's years (~30 each) + the current year's brands (~40 each) +
 * those brands' sets (a few hundred rows) + each BSC-carrying set's variant
 * types (~3-5) + one card probe per set. Nothing is unbounded. `setsToBuildDoor`
 * is one set per call: its variant types, and for a set with cards the wizard's
 * link probe (`LINK_PROBE_CARD_BUDGET` card reads at most, plus the rows from
 * the set down).
 */
import { v } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { mapBounded, settleAll } from "./lib/boundedConcurrency";
import { parseYear } from "./lib/selectorAncestry";
import {
  BLOCKED_NO_BASE,
  MAX_VARIANT_TYPES_PER_SET,
  pickBaseVariantType,
} from "./parallelChecklistBuild";
import { slotIds } from "./platformSlots";
import { setUpStateOf } from "./setUp";

/** The most sets the list returns. `total` still counts every set found. */
export const SETS_TO_BUILD_CAP = 50;

/** Years under one sport, brands under one year, sets under one brand. */
const MAX_YEARS_PER_SPORT = 200;
const MAX_BRANDS_PER_YEAR = 500;
const MAX_SETS_PER_BRAND = 1000;
const MAX_SPORTS = 100;
/** Insert/parallel rows read to find one card of a set with no Base (NEO-791). */
const NO_BASE_PROBE_INSERTS = 200;
const NO_BASE_PROBE_PARALLELS = 50;
/**
 * Rows plus cards one `setsToBuild` call may read, across ALL no-Base
 * candidates together, to find their probe cards (NEO-791). Each candidate is
 * bounded by the two caps above, but a hundred of them are not; this keeps the
 * whole query under Convex's read limit. Spent, the remaining no-Base sets stay
 * listed and the answer says `truncated`.
 */
export const NO_BASE_PROBE_BUDGET = 3000;

/** The budget a call starts with. Test seam only: see `setNoBaseProbeBudgetForTest`. */
let noBaseProbeBudget = NO_BASE_PROBE_BUDGET;

/** Test seam: shrink the shared probe budget so a test need not seed 3000 rows. Call with no argument to restore. */
export function setNoBaseProbeBudgetForTest(budget: number = NO_BASE_PROBE_BUDGET): void {
  noBaseProbeBudget = budget;
}

type Row = Doc<"selectorOptions">;

type Candidate = {
  set: Row;
  label: string;
  sportLabel: string;
};

function carriesBscId(row: Row): boolean {
  return slotIds(row, "bsc").length > 0;
}

function cardIsBscLinked(card: Doc<"cardChecklist">): boolean {
  return !!card.platformData?.bsc?.ref;
}

/**
 * The BSC-carrying sets of the current year, under BSC-carrying sports, each
 * with its Set Builder label ("2026 Topps Chrome"). `truncated` is true when a
 * walk hit one of its bounds.
 */
async function currentYearBscSets(
  ctx: Pick<QueryCtx, "db">,
  currentYear: number,
  /**
   * NEO-791: walk this sport only (`null`: no sport, an id that names none);
   * `undefined` walks them all. Every BSC-carrying sport is named in `sports`
   * either way.
   */
  onlySportId: Id<"selectorOptions"> | null | undefined,
): Promise<{
  candidates: Candidate[];
  sports: { sportId: Id<"selectorOptions">; label: string }[];
  truncated: boolean;
}> {
  let truncated = false;
  const sportList: { sportId: Id<"selectorOptions">; label: string }[] = [];

  const sports = await ctx.db
    .query("selectorOptions")
    .withIndex("by_level", (q) => q.eq("level", "sport"))
    .take(MAX_SPORTS + 1);
  if (sports.length > MAX_SPORTS) truncated = true;

  // NEO-845: every read below is the one the walk always made; they run
  // together (per sport, per year, per brand) instead of one await at a time.
  // Each level's results are joined in the walk's own order (sport, year,
  // brand, set), so `candidates` comes out exactly as the sequential walk
  // listed it.
  const walked: Row[] = [];
  for (const sport of sports.slice(0, MAX_SPORTS)) {
    if (!carriesBscId(sport)) continue;
    sportList.push({ sportId: sport._id, label: sport.value });
    if (onlySportId !== undefined && sport._id !== onlySportId) continue;
    walked.push(sport);
  }

  const walkYear = async (
    sport: Row,
    year: Row,
  ): Promise<{ candidates: Candidate[]; truncated: boolean }> => {
    let yearTruncated = false;
    const found: Candidate[] = [];
    const brands = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) =>
        q.eq("level", "manufacturer").eq("parentId", year._id),
      )
      .take(MAX_BRANDS_PER_YEAR + 1);
    if (brands.length > MAX_BRANDS_PER_YEAR) yearTruncated = true;

    const setsByBrand = await mapBounded(
      brands.slice(0, MAX_BRANDS_PER_YEAR),
      async (brand) => {
        const sets = await ctx.db
          .query("selectorOptions")
          .withIndex("by_level_and_parent", (q) =>
            q.eq("level", "setName").eq("parentId", brand._id),
          )
          .take(MAX_SETS_PER_BRAND + 1);
        return { brand, sets };
      },
    );
    for (const { brand, sets } of setsByBrand) {
      if (sets.length > MAX_SETS_PER_BRAND) yearTruncated = true;
      for (const set of sets.slice(0, MAX_SETS_PER_BRAND)) {
        if (!carriesBscId(set)) continue;
        found.push({
          set,
          // The Set Builder's own label: year, brand, set name, space-joined
          // (`buildSetLabel` in selectorOptions.ts, which is module-private).
          label: [year.value, brand.value, set.value].filter(Boolean).join(" "),
          sportLabel: sport.value,
        });
      }
    }
    return { candidates: found, truncated: yearTruncated };
  };

  const walkSport = async (
    sport: Row,
  ): Promise<{ candidates: Candidate[]; truncated: boolean }> => {
    const years = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) =>
        q.eq("level", "year").eq("parentId", sport._id),
      )
      .take(MAX_YEARS_PER_SPORT + 1);
    const sportTruncated = years.length > MAX_YEARS_PER_SPORT;
    const perYear = await Promise.all(
      years
        .slice(0, MAX_YEARS_PER_SPORT)
        .filter((year) => parseYear(year.value) === currentYear)
        .map((year) => walkYear(sport, year)),
    );
    return {
      candidates: perYear.flatMap((entry) => entry.candidates),
      truncated: sportTruncated || perYear.some((entry) => entry.truncated),
    };
  };

  const perSport = await Promise.all(walked.map((sport) => walkSport(sport)));
  const candidates: Candidate[] = perSport.flatMap((entry) => entry.candidates);
  if (perSport.some((entry) => entry.truncated)) truncated = true;
  sportList.sort((a, b) =>
    a.label.localeCompare(b.label, "en", { sensitivity: "base" }),
  );
  return { candidates, sports: sportList, truncated };
}

/** The shared read budget of one `setsToBuild` call's no-Base probes. */
type ProbeBudget = {
  left: number;
  /** The budget is spent: no further probe reads anything. */
  exhausted: boolean;
  /** A probe stopped at the budget or a per-level cap, so `total` is a floor. */
  truncated: boolean;
};

/**
 * NEO-791 — does any ONE card under a Base-less set carry a BSC ref? The probe is
 * the first card of the first insert or parallel row that holds cards (Q1,
 * Jason: "any one card"), found through the rows' own counts so an empty row is
 * not read. Bounded: `NO_BASE_PROBE_INSERTS` insert rows per type and
 * `NO_BASE_PROBE_PARALLELS` parallel rows per insert, and every row or card read
 * is charged to `budget`, shared by every candidate in the query. Past a cap or
 * the budget no card was found, so the set stays listed and `budget.truncated`
 * says so.
 */
async function noBaseHasLinkedCard(
  ctx: Pick<QueryCtx, "db">,
  variantTypes: readonly Row[],
  budget: ProbeBudget,
): Promise<boolean> {
  if (budget.exhausted) return false;
  // One card read, or false once the budget cannot pay for it.
  const firstCard = async (rowId: Id<"selectorOptions">) => {
    if (budget.left <= 0) {
      budget.exhausted = true;
      budget.truncated = true;
      return undefined;
    }
    budget.left -= 1;
    return ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", rowId))
      .first();
  };
  // Up to `cap` child rows, as many as the budget pays for; one more is peeked
  // to learn whether the cap or the budget cut the read short.
  const childRows = async (
    level: "insert" | "parallel",
    parentId: Id<"selectorOptions">,
    cap: number,
  ) => {
    const room = Math.min(cap, budget.left);
    const rows = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) =>
        q.eq("level", level).eq("parentId", parentId),
      )
      .take(room + 1);
    budget.left = Math.max(0, budget.left - rows.length);
    if (rows.length > room) {
      budget.truncated = true;
      if (room < cap) budget.exhausted = true;
    }
    return rows.slice(0, room);
  };
  for (const type of variantTypes) {
    if (type.subtreeCardCount === 0) continue;
    for (const insert of await childRows("insert", type._id, NO_BASE_PROBE_INSERTS)) {
      if ((insert.cardCount ?? 0) > 0) {
        const card = await firstCard(insert._id);
        if (budget.exhausted) return false;
        if (card !== null && card !== undefined) return cardIsBscLinked(card);
      }
      if (insert.subtreeCardCount === 0) continue;
      for (const parallel of await childRows("parallel", insert._id, NO_BASE_PROBE_PARALLELS)) {
        if ((parallel.cardCount ?? 0) === 0) continue;
        const card = await firstCard(parallel._id);
        if (budget.exhausted) return false;
        if (card !== null && card !== undefined) return cardIsBscLinked(card);
      }
      if (budget.exhausted) return false;
    }
    if (budget.exhausted) return false;
  }
  return false;
}

export const setsToBuild = query({
  args: {
    // NEO-791: one sport's sets. A string, not `v.id`, so an id from a stale or
    // pasted link answers with an empty list instead of a validator throw.
    sportId: v.optional(v.string()),
  },
  returns: v.object({
    sets: v.array(
      v.object({
        setId: v.id("selectorOptions"),
        label: v.string(),
        sportLabel: v.string(),
      }),
    ),
    total: v.number(),
    // More sets are listed than the rows returned (the cap).
    capped: v.boolean(),
    // A walk bound stopped the read early, so `total` is a floor.
    truncated: v.boolean(),
    // Every BSC-carrying sport, A-Z, whatever the filter (NEO-791).
    sports: v.array(
      v.object({ sportId: v.id("selectorOptions"), label: v.string() }),
    ),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);

    const currentYear = new Date().getUTCFullYear();
    // An id that is not a selectorOptions id lists nothing; one that is but is
    // not a BSC-carrying sport is never reached by the walk, so lists nothing.
    const onlySportId =
      args.sportId === undefined
        ? undefined
        : ctx.db.normalizeId("selectorOptions", args.sportId);
    const { candidates, sports, truncated } = await currentYearBscSets(
      ctx,
      currentYear,
      onlySportId,
    );

    const listed: Candidate[] = [];
    const probeBudget: ProbeBudget = {
      left: noBaseProbeBudget,
      exhausted: false,
      truncated: false,
    };

    // One read per set: its Base's variant types, then one card probe.
    // NEO-845: the variant-type reads run together, then the Base card probes
    // run together; the no-Base probes share `probeBudget`, so they stay one
    // after another in candidate order (which sets get probed before the budget
    // runs out depends on it). `isListed` is read in candidate order, so
    // `listed` is exactly what the sequential loop built.
    const variantTypesOf = await mapBounded(candidates, (candidate) =>
      ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) =>
          q.eq("level", "variantType").eq("parentId", candidate.set._id),
        )
        .take(MAX_VARIANT_TYPES_PER_SET + 1),
    );

    const isListed: boolean[] = candidates.map(() => false);
    const baseProbes: { index: number; baseId: Id<"selectorOptions"> }[] = [];
    const noBase: { index: number; variantTypes: Row[] }[] = [];
    candidates.forEach((candidate, index) => {
      const variantTypes = variantTypesOf[index];
      // Too many variant types to tell whether there is exactly one Base.
      if (variantTypes.length > MAX_VARIANT_TYPES_PER_SET) return;

      const picked = pickBaseVariantType(variantTypes);
      if (!("base" in picked)) {
        // No Base: listed unless any one card under the set is BSC-linked (Q1).
        // Several Bases: no single Base to read, so it is not listed.
        if (picked.blockedReason === BLOCKED_NO_BASE) noBase.push({ index, variantTypes });
        return;
      }
      // Jason, 2026-12-10: any one card from the Base is enough.
      baseProbes.push({ index, baseId: picked.base._id });
    });
    await settleAll([
      mapBounded(baseProbes, async ({ index, baseId }) => {
        const probe = await ctx.db
          .query("cardChecklist")
          .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", baseId))
          .first();
        isListed[index] = probe === null || !cardIsBscLinked(probe);
      }),
      (async () => {
        for (const { index, variantTypes } of noBase) {
          isListed[index] = !(await noBaseHasLinkedCard(ctx, variantTypes, probeBudget));
        }
      })(),
    ]);
    candidates.forEach((candidate, index) => {
      if (isListed[index]) listed.push(candidate);
    });

    listed.sort((a, b) => b.set._creationTime - a.set._creationTime);
    return {
      sets: listed.slice(0, SETS_TO_BUILD_CAP).map((entry) => ({
        setId: entry.set._id,
        label: entry.label,
        sportLabel: entry.sportLabel,
      })),
      total: listed.length,
      capped: listed.length > SETS_TO_BUILD_CAP,
      truncated: truncated || probeBudget.truncated,
      sports,
    };
  },
});

/**
 * Which door one listed set shows: "setUp" exactly when the Set Up wizard
 * accepts it (`setUpStateOf(...).eligible`, the wizard's own function: at most
 * one Base, no Base only with zero cards, and either zero cards in the subtree
 * or, with cards, a marketplace side some part could still be linked on,
 * NEO-779); anything else, including
 * an id that is not a set, is "sync" (the Set Builder, whose column syncs
 * Variant Types on entry). Read per row, on demand, so the list stays cheap.
 */
export const setsToBuildDoor = query({
  args: { setId: v.id("selectorOptions") },
  returns: v.union(v.literal("setUp"), v.literal("sync")),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const set = await ctx.db.get(args.setId);
    if (!set || set.level !== "setName") return "sync";
    return (await setUpStateOf(ctx, set)).eligible ? "setUp" : "sync";
  },
});
