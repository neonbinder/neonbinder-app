/**
 * NEO-780 — "Sets to build": the live list of the sets, from the admin's oldest
 * year through the current one, that carry a BSC id whose Base has no
 * BSC-linked card.
 *
 * Jason, verbatim: "For every set that is already linked check to see if the
 * first card in Base is linked to BSC, if it is not then add it to the list."
 *
 * ## Pages (NEO-1142)
 *
 * The list is newest-created set first, `SETS_TO_BUILD_CAP` a page; sets created
 * at the same instant go by id. `nextCursor` is the last row's place in that
 * order, present while more follow, and `cursor` asks for the rows after it. It
 * is a position, not a row: a set built between two pages (the cursor's own
 * included) repeats or skips nothing. `total` is every set found, whatever the
 * page. `search` is the other way in: any set by name, built or not.
 *
 * ## Live, nothing stored
 *
 * Read from the catalogue every time (the admin screens and the MCP call the
 * `setsToBuild` action once on demand; nothing subscribes). A set leaves the
 * list the moment its Base's first card carries a BSC ref, so no flag, queue or
 * answer is kept (invariant 9).
 *
 * ## The years (NEO-1159)
 *
 * Jason, 2027-01-01: "instead [of current year] be whatever years the admin
 * sets as the oldest loaded". One stored value for every sport
 * (`setsToBuildSettings`, `setOldestYear`); the newest year is always the
 * current UTC year. No stored value, or one after the current year, is the
 * current year only. The nightly new-set check covers the same range
 * (`yearRange`, `bscNewSetCheck.ts`).
 *
 * ## The rule
 *
 *   - Scope: `setName` rows under a `year` row in that range (the year row's
 *     value is read by its first four digits, so "2026-27" counts as 2026; a
 *     value that does not start with exactly four, from 1000 to 2999, is no
 *     year), under a `sport`
 *     row that carries a BSC id.
 *   - A set is listed when it carries a BSC id AND the one Base card probed
 *     has no BSC link. Jason, 2026-12-10: "any one card" from the Base is
 *     enough, so the probe is whichever Base card `by_selector_option` returns
 *     first (`.first()`); no ordering, no full Base read.
 *   - A Base with no cards has no linked card, so it is listed. A set with
 *     SEVERAL Base rows has no single Base to read and is not listed (nothing
 *     is guessed).
 *   - NEO-1138: an empty Base that the parallels pass over
 *     (`baseCountsForParallels`: nothing to build it from, beside a Parallel
 *     type that holds a list) is no Base, and the next rule decides.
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
 * ## One query per year (NEO-1159)
 *
 * Convex bounds ONE query at 4,096 index ranges read (each `db.query` and
 * `db.get` is one), 32,000 documents scanned and 16 MiB read
 * (docs.convex.dev/production/state/limits). A full year can hold around 14
 * sports, 115 brands and 1,050 sets. A year costs one range per sport's year
 * row, one per brand and two per BSC set (variant types, card probe), so about
 * 2,200 ranges: two such years do not fit in one query.
 *
 * So `setsToBuild` is an action:
 *
 *   - `listPlan` (one query): the range, the sports, the "Oldest year" options
 *     and the year rows of each calendar year to read.
 *   - `setsInYear` (one query per calendar year, its own limits): that year's
 *     sets, at most `SETS_TO_BUILD_CAP` of those after the cursor, plus the
 *     year's total and how many follow the cursor.
 *   - the action merges them (`newestSets`), so every client still gets one
 *     answer and none holds the rule.
 *
 * The years are read in separate transactions, so a write landing between them
 * shows in the years read after it. Nothing is stored, and the next read is
 * current. A year whose query fails lists nothing and marks the answer
 * `truncated`; the other years keep their rows. When that leaves no row at all
 * the whole read fails, so an unread year never reads as nothing to build.
 *
 * ## Read cost
 *
 * Every read goes through `by_level` / `by_level_and_parent` /
 * `by_selector_option` (no new index). `listPlan` reads the settings row, the
 * sports (a dozen) and their year rows (~30 each). `setsInYear` reads that
 * year's brands, their sets, each BSC set's variant types (~4) and one card a
 * set: about 6,400 documents at 2026's size above, plus the no-Base probes
 * (`NO_BASE_PROBE_BUDGET`). Nothing is unbounded: a year that outgrows
 * `WALK_RANGE_BUDGET` stops there and the answer says `truncated`, without
 * costing any other year its rows. `setsToBuildDoor` is one set per call: its
 * variant types, and for a set with cards the wizard's link probe
 * (`LINK_PROBE_CARD_BUDGET` card reads at most, plus the rows from the set
 * down).
 */
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import { action, internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { baseCountsForParallels } from "./baseForParallels";
import { mapBounded, settleAll } from "./lib/boundedConcurrency";
import { parseYear } from "./lib/selectorAncestry";
import { MIN_QUERY_CHARS } from "./collectionCatalog";
import { CatalogReader } from "./lib/catalogView";
import { clampSearchQuery } from "./lib/searchQueryClamp";
import {
  BLOCKED_NO_BASE,
  MAX_VARIANT_TYPES_PER_SET,
  pickBaseVariantType,
} from "./parallelChecklistBuild";
import { slotIds } from "./platformSlots";
import { setUpStateOf } from "./setUp";
import { variantTypeKind } from "./variantRole";

/** The most sets one page of the list returns. `total` still counts every set found. */
export const SETS_TO_BUILD_CAP = 50;

/** NEO-1142 — the most sets `search` returns. */
export const SET_SEARCH_LIMIT = 50;
/**
 * The name matches `search` reads before the sport, brand and year words narrow
 * them. Each costs at most four index ranges (set, brand, year, sport), so this
 * stays inside one query's 4,096.
 */
const SET_SEARCH_SCAN = 500;

/** Years under one sport, brands under one year, sets under one brand. */
const MAX_YEARS_PER_SPORT = 200;
const MAX_BRANDS_PER_YEAR = 500;
const MAX_SETS_PER_BRAND = 1000;
const MAX_SPORTS = 100;
/** Insert/parallel rows read to find one card of a set with no Base (NEO-791). */
const NO_BASE_PROBE_INSERTS = 200;
const NO_BASE_PROBE_PARALLELS = 50;
/**
 * Rows plus cards one year's query may read, across ALL of that year's no-Base
 * candidates together, to find their probe cards (NEO-791; per year since
 * NEO-1159). Each candidate is bounded by the two caps above, but a hundred of
 * them are not; this keeps the query under Convex's read limit. Spent, that
 * year's remaining no-Base sets stay listed and the answer says `truncated`.
 */
export const NO_BASE_PROBE_BUDGET = 3000;

/** The budget a year's query starts with. Test seam only: see `setNoBaseProbeBudgetForTest`. */
let noBaseProbeBudget = NO_BASE_PROBE_BUDGET;

/** Test seam: shrink the shared probe budget so a test need not seed 3000 rows. Call with no argument to restore. */
export function setNoBaseProbeBudgetForTest(budget: number = NO_BASE_PROBE_BUDGET): void {
  noBaseProbeBudget = budget;
}

/**
 * NEO-1138 — the index ranges `baseCountsForParallels` costs for one empty Base:
 * its card, its checklist links, the ready checklist, the section, its job and the set row.
 */
const EMPTY_BASE_CHECK_RANGES = 6;

/**
 * NEO-1159 — the index ranges one year's query (`setsInYear`) may read, of
 * Convex's 4,096. At 115 brands a year that is about 1,800 BSC sets. Past it the
 * rest of that year is not read and the answer says `truncated`.
 */
export const WALK_RANGE_BUDGET = 3800;

let walkRangeBudget = WALK_RANGE_BUDGET;

/** Test seam: shrink the walk budget so a test need not seed thousands of rows. Call with no argument to restore. */
export function setWalkBudgetForTest(ranges: number = WALK_RANGE_BUDGET): void {
  walkRangeBudget = ranges;
}

/** What is left of one year query's walk budget. */
type WalkBudget = {
  ranges: number;
  /** The budget cut the walk short, so `total` is a floor. */
  truncated: boolean;
};

type Row = Doc<"selectorOptions">;

/** The years Sets to Build and the nightly new-set check cover, both ends included. */
export type YearRange = { oldest: number; newest: number };

/**
 * The range in effect: the stored oldest year through the current UTC year. No
 * stored year, or one after the current year, is the current year only.
 */
export async function readYearRange(ctx: Pick<QueryCtx, "db">): Promise<YearRange> {
  const newest = new Date().getUTCFullYear();
  const stored = await ctx.db.query("setsToBuildSettings").first();
  const oldest = stored && stored.oldestYear <= newest ? stored.oldestYear : newest;
  return { oldest, newest };
}

/**
 * A year row's year: `parseYear` on a value that starts with exactly four
 * digits, from 1000 to 2999 ("2026-27" is 2026). Any other value ("198",
 * "0198", "-20000") is no year.
 */
function yearOfRow(value: string): number | undefined {
  return /^[12]\d{3}(?!\d)/.test(value) ? parseYear(value) : undefined;
}

/** A year row's year when it is in the range. */
export function yearInRange(value: string, range: YearRange): number | undefined {
  const year = yearOfRow(value);
  return year !== undefined && year >= range.oldest && year <= range.newest ? year : undefined;
}

/**
 * The years an admin can pick as the oldest: newest first, down to the earliest
 * year row, and always as far as the value in effect.
 */
function yearOptions(yearRows: readonly Row[], range: YearRange): number[] {
  let earliest = range.oldest;
  for (const row of yearRows) {
    const year = yearOfRow(row.value);
    if (year !== undefined && year < earliest) earliest = year;
  }
  const options: number[] = [];
  for (let year = range.newest; year >= earliest; year -= 1) options.push(year);
  return options;
}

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

/** Every BSC-carrying sport with its year rows, in the order the index gives them. */
async function readBscSportYears(ctx: Pick<QueryCtx, "db">): Promise<{
  sports: { sport: Row; years: Row[]; truncated: boolean }[];
  /** There are more sport rows than were read. */
  truncated: boolean;
}> {
  const sports = await ctx.db
    .query("selectorOptions")
    .withIndex("by_level", (q) => q.eq("level", "sport"))
    .take(MAX_SPORTS + 1);
  const withYears = await Promise.all(
    sports
      .slice(0, MAX_SPORTS)
      .filter(carriesBscId)
      .map(async (sport) => {
        const years = await ctx.db
          .query("selectorOptions")
          .withIndex("by_level_and_parent", (q) =>
            q.eq("level", "year").eq("parentId", sport._id),
          )
          .take(MAX_YEARS_PER_SPORT + 1);
        return {
          sport,
          years: years.slice(0, MAX_YEARS_PER_SPORT),
          truncated: years.length > MAX_YEARS_PER_SPORT,
        };
      }),
  );
  return { sports: withYears, truncated: sports.length > MAX_SPORTS };
}

/** A year row to walk, with what its sets' labels need. */
const yearRowValidator = v.object({
  yearId: v.id("selectorOptions"),
  yearValue: v.string(),
  sportLabel: v.string(),
});
type YearRow = Infer<typeof yearRowValidator>;

/** As many of `items` as the range budget pays for, one range each. */
function afford<T>(walk: WalkBudget, items: readonly T[], room: number = walk.ranges): T[] {
  const paid = items.slice(0, Math.max(0, room));
  walk.ranges -= paid.length;
  if (paid.length < items.length) walk.truncated = true;
  return paid;
}

/**
 * The BSC-carrying sets under one calendar year's rows, each with its Set
 * Builder label ("2026 Topps Chrome"). `truncated` is true when a walk hit one
 * of its bounds.
 */
async function bscSetsInYear(
  ctx: Pick<QueryCtx, "db">,
  yearRows: readonly YearRow[],
  walk: WalkBudget,
): Promise<{ candidates: Candidate[]; truncated: boolean }> {
  let truncated = false;

  // NEO-845: the reads of one level run together (brands, then sets) instead of
  // one await at a time. Results are joined in the walk's own order (sport,
  // year row, brand, set), and the budget is charged in that order before the
  // reads go out, so what a spent budget drops never depends on which read
  // finished first.
  const brandsPerYear = await mapBounded(afford(walk, yearRows), async (yearRow) => {
    const brands = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) =>
        q.eq("level", "manufacturer").eq("parentId", yearRow.yearId),
      )
      .take(MAX_BRANDS_PER_YEAR + 1);
    return { yearRow, brands };
  });
  const allBrands = brandsPerYear.flatMap(({ yearRow, brands }) => {
    if (brands.length > MAX_BRANDS_PER_YEAR) truncated = true;
    return brands.slice(0, MAX_BRANDS_PER_YEAR).map((brand) => ({ yearRow, brand }));
  });

  const setsPerBrand = await mapBounded(afford(walk, allBrands), async (entry) => {
    const sets = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) =>
        q.eq("level", "setName").eq("parentId", entry.brand._id),
      )
      .take(MAX_SETS_PER_BRAND + 1);
    return { ...entry, sets };
  });

  const candidates: Candidate[] = [];
  for (const { yearRow, brand, sets } of setsPerBrand) {
    if (sets.length > MAX_SETS_PER_BRAND) truncated = true;
    for (const set of sets.slice(0, MAX_SETS_PER_BRAND)) {
      if (!carriesBscId(set)) continue;
      candidates.push({
        set,
        // The Set Builder's own label: year, brand, set name, space-joined
        // (`buildSetLabel` in selectorOptions.ts, which is module-private).
        label: [yearRow.yearValue, brand.value, set.value].filter(Boolean).join(" "),
        sportLabel: yearRow.sportLabel,
      });
    }
  }
  return { candidates, truncated };
}

/** The shared read budget of one year query's no-Base probes. */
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
 * is charged to `budget`, shared by every candidate in the year's query. Each
 * read is also one of the walk's index ranges (NEO-1159). Past a cap or either
 * budget no card was found, so the set stays listed and `budget.truncated` says
 * so.
 */
async function noBaseHasLinkedCard(
  ctx: Pick<QueryCtx, "db">,
  variantTypes: readonly Row[],
  budget: ProbeBudget,
  walk: WalkBudget,
): Promise<boolean> {
  if (budget.exhausted) return false;
  // One card read, or false once the budget cannot pay for it.
  const firstCard = async (rowId: Id<"selectorOptions">) => {
    if (budget.left <= 0 || walk.ranges <= 0) {
      budget.exhausted = true;
      budget.truncated = true;
      return undefined;
    }
    budget.left -= 1;
    walk.ranges -= 1;
    const card = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", rowId))
      .first();
    return card;
  };
  // Up to `cap` child rows, as many as the budget pays for; one more is peeked
  // to learn whether the cap or the budget cut the read short.
  const childRows = async (
    level: "insert" | "parallel",
    parentId: Id<"selectorOptions">,
    cap: number,
  ) => {
    if (walk.ranges <= 0) {
      budget.exhausted = true;
      budget.truncated = true;
      return [];
    }
    walk.ranges -= 1;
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

/**
 * The sets of `candidates` that still need building, in their own order,
 * reading as many as the walk budget pays for.
 */
async function stillToBuild(
  ctx: Pick<QueryCtx, "db">,
  candidates: readonly Candidate[],
  probeBudget: ProbeBudget,
  walk: WalkBudget,
): Promise<Candidate[]> {
  // One read per set: its Base's variant types, then one card probe, so a set
  // is taken only when the budget pays for both.
  // NEO-845: the variant-type reads run together, then the Base card probes
  // run together; the no-Base probes share `probeBudget`, so they stay one
  // after another in candidate order (which sets get probed before the budget
  // runs out depends on it). `isListed` is read in candidate order, so the
  // result is exactly what a sequential loop would build.
  const paid = afford(walk, candidates, Math.floor(walk.ranges / 2));
  const variantTypesOf = await mapBounded(paid, (candidate) =>
    ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) =>
        q.eq("level", "variantType").eq("parentId", candidate.set._id),
      )
      .take(MAX_VARIANT_TYPES_PER_SET + 1),
  );

  const isListed: boolean[] = paid.map(() => false);
  const baseProbes: { index: number; base: Row; variantTypes: Row[] }[] = [];
  // Empty Bases beside a Parallel type that may hold cards (NEO-1138).
  const emptyBases: { index: number; base: Row; variantTypes: Row[] }[] = [];
  const noBase: { index: number; variantTypes: Row[] }[] = [];
  paid.forEach((_candidate, index) => {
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
    baseProbes.push({ index, base: picked.base, variantTypes });
  });
  walk.ranges -= baseProbes.length;
  await settleAll([
    mapBounded(baseProbes, async ({ index, base, variantTypes }) => {
      const probe = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", base._id))
        .first();
      isListed[index] = probe === null || !cardIsBscLinked(probe);
      // NEO-1138: only an empty Base beside a Parallel type that holds (or may
      // hold) cards can be passed over; no other set costs a read.
      const parallelsMayHoldCards = variantTypes.some(
        (type) => variantTypeKind(type) === "parallel" && type.subtreeCardCount !== 0,
      );
      if (probe === null && parallelsMayHoldCards) emptyBases.push({ index, base, variantTypes });
    }),
    (async () => {
      for (const { index, variantTypes } of noBase) {
        isListed[index] = !(await noBaseHasLinkedCard(ctx, variantTypes, probeBudget, walk));
      }
    })(),
  ]);
  // One after another, in candidate order: they share the budgets, so which
  // sets a spent budget leaves listed never depends on which read finished first.
  for (const { index, base, variantTypes } of emptyBases.sort((a, b) => a.index - b.index)) {
    if (walk.ranges < EMPTY_BASE_CHECK_RANGES) break;
    walk.ranges -= EMPTY_BASE_CHECK_RANGES;
    if (await baseCountsForParallels(ctx, base, variantTypes)) continue;
    isListed[index] = !(await noBaseHasLinkedCard(ctx, variantTypes, probeBudget, walk));
  }
  return paid.filter((_candidate, index) => isListed[index]);
}

const listedSetFields = {
  setId: v.id("selectorOptions"),
  label: v.string(),
  sportLabel: v.string(),
};

/** A listed set with its creation time, which the merge orders by and the answer drops. */
const datedSetValidator = v.object({ ...listedSetFields, createdAt: v.number() });

/** A row's place in the list's order. */
const positionFields = { createdAt: v.number(), setId: v.id("selectorOptions") };
type ListPosition = { createdAt: number; setId: string };

/**
 * The list's order: the newest-created set first, across every year. Two rows
 * created at the same instant go by id, so every row has one place and a cursor
 * can name it.
 */
function listOrder(a: ListPosition, b: ListPosition): number {
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  if (a.setId === b.setId) return 0;
  return a.setId < b.setId ? -1 : 1;
}

/**
 * One page in the list's order: at most `SETS_TO_BUILD_CAP` rows. A year's query
 * applies it to its own rows, so it sends no more than could ever be on the
 * page, and the action to the merge.
 */
function newestSets<T extends ListPosition>(rows: readonly T[]): T[] {
  return [...rows].sort(listOrder).slice(0, SETS_TO_BUILD_CAP);
}

const CURSOR_SEPARATOR = "|";

function encodeCursor(row: ListPosition): string {
  return `${row.createdAt}${CURSOR_SEPARATOR}${row.setId}`;
}

/** The position a cursor names. Anything that is not a position is refused. */
function decodeCursor(cursor: string): { createdAt: number; setId: Id<"selectorOptions"> } {
  const at = cursor.indexOf(CURSOR_SEPARATOR);
  const createdAt = Number(cursor.slice(0, at));
  const setId = cursor.slice(at + 1);
  if (at <= 0 || !Number.isFinite(createdAt) || setId === "") {
    throw new ConvexError("That page cursor isn't from this list. Start again without one.");
  }
  return { createdAt, setId: setId as Id<"selectorOptions"> };
}

const sportsValidator = v.array(
  v.object({ sportId: v.id("selectorOptions"), label: v.string() }),
);
const yearsValidator = v.object({
  oldest: v.number(),
  newest: v.number(),
  options: v.array(v.number()),
});

const listPlanValidator = v.object({
  sports: sportsValidator,
  years: yearsValidator,
  /** The year rows to read, one entry per calendar year that has any, newest first. */
  calendarYears: v.array(v.array(yearRowValidator)),
  /** A sport or year read stopped at its bound. */
  truncated: v.boolean(),
});
type ListPlan = Infer<typeof listPlanValidator>;

/** `setsToBuild`'s first read: everything but the sets themselves. */
export const listPlan = internalQuery({
  args: { sportId: v.optional(v.string()) },
  returns: listPlanValidator,
  handler: async (ctx, args): Promise<ListPlan> => {
    // An id that is not a selectorOptions id lists nothing; one that is but is
    // not a BSC-carrying sport is never reached by the walk, so lists nothing.
    const onlySportId =
      args.sportId === undefined
        ? undefined
        : ctx.db.normalizeId("selectorOptions", args.sportId);
    const range = await readYearRange(ctx);
    const bsc = await readBscSportYears(ctx);

    let truncated = bsc.truncated;
    // NEO-791: walk this sport only (`null`: no sport, an id that names none);
    // `undefined` walks them all.
    const yearsInRange = new Map<number, YearRow[]>();
    for (const { sport, years, truncated: yearsTruncated } of bsc.sports) {
      if (onlySportId !== undefined && sport._id !== onlySportId) continue;
      if (yearsTruncated) truncated = true;
      for (const year of years) {
        const value = yearInRange(year.value, range);
        if (value === undefined) continue;
        const yearRow = { yearId: year._id, yearValue: year.value, sportLabel: sport.value };
        const rows = yearsInRange.get(value);
        if (rows) rows.push(yearRow);
        else yearsInRange.set(value, [yearRow]);
      }
    }

    return {
      sports: bsc.sports
        .map(({ sport }) => ({ sportId: sport._id, label: sport.value }))
        .sort((a, b) => a.label.localeCompare(b.label, "en", { sensitivity: "base" })),
      years: {
        ...range,
        options: yearOptions(bsc.sports.flatMap((entry) => entry.years), range),
      },
      calendarYears: [...yearsInRange].sort(([a], [b]) => b - a).map(([, rows]) => rows),
      truncated,
    };
  },
});

const yearSetsValidator = v.object({
  /** The year's newest sets after the cursor, at most `SETS_TO_BUILD_CAP`. */
  sets: v.array(datedSetValidator),
  /** Every set of the year found, listed or not. */
  total: v.number(),
  /** The year's sets after the cursor (all of them with no cursor). */
  remaining: v.number(),
  truncated: v.boolean(),
});
type YearSets = Infer<typeof yearSetsValidator>;

/** One calendar year's sets still to build, under its own query limits (NEO-1159). */
export const setsInYear = internalQuery({
  args: {
    yearRows: v.array(yearRowValidator),
    after: v.optional(v.object(positionFields)),
  },
  returns: yearSetsValidator,
  handler: async (ctx, args): Promise<YearSets> => {
    const walk: WalkBudget = { ranges: walkRangeBudget, truncated: false };
    const probeBudget: ProbeBudget = {
      left: noBaseProbeBudget,
      exhausted: false,
      truncated: false,
    };
    const found = await bscSetsInYear(ctx, args.yearRows, walk);
    const listed = await stillToBuild(ctx, found.candidates, probeBudget, walk);
    const rows = listed.map((entry) => ({
      setId: entry.set._id,
      label: entry.label,
      sportLabel: entry.sportLabel,
      createdAt: entry.set._creationTime,
    }));
    const { after } = args;
    const following = after ? rows.filter((row) => listOrder(row, after) > 0) : rows;
    return {
      sets: newestSets(following),
      total: listed.length,
      remaining: following.length,
      truncated: found.truncated || walk.truncated || probeBudget.truncated,
    };
  },
});

const setsToBuildValidator = v.object({
  sets: v.array(v.object(listedSetFields)),
  total: v.number(),
  // More sets follow the rows returned (the cap).
  capped: v.boolean(),
  // NEO-1142: pass it back as `cursor` for the rows that follow; absent on the last page.
  nextCursor: v.optional(v.string()),
  // A walk bound stopped the read early, so `total` is a floor.
  truncated: v.boolean(),
  // Every BSC-carrying sport, A-Z, whatever the filter (NEO-791).
  sports: sportsValidator,
  // NEO-1159: the range listed, and what the "Oldest year" select offers
  // (newest first, the same whatever the Sport filter).
  years: yearsValidator,
});

/** The list (the rule is in the file header). An action so each year is its own query (NEO-1159). */
export const setsToBuild = action({
  args: {
    // NEO-791: one sport's sets. A string, not `v.id`, so an id from a stale or
    // pasted link answers with an empty list instead of a validator throw.
    sportId: v.optional(v.string()),
    // NEO-1142: an earlier answer's `nextCursor`; omitted, the first page.
    cursor: v.optional(v.string()),
  },
  returns: setsToBuildValidator,
  handler: async (ctx, args): Promise<Infer<typeof setsToBuildValidator>> => {
    await requireAdmin(ctx);

    const after = args.cursor === undefined ? undefined : decodeCursor(args.cursor);
    const plan: ListPlan = await ctx.runQuery(internal.setsToBuild.listPlan, {
      sportId: args.sportId,
    });
    // `mapBounded` keeps the plan's order (newest year first), whatever order the queries finish in.
    const failures: unknown[] = [];
    const parts: YearSets[] = await mapBounded(plan.calendarYears, async (yearRows) => {
      try {
        return await ctx.runQuery(internal.setsToBuild.setsInYear, {
          yearRows,
          ...(after ? { after } : {}),
        });
      } catch (e) {
        // One year that cannot be read does not cost the others their rows.
        // The year and the error's name only: Convex's message names rows.
        console.warn(
          JSON.stringify({
            msg: "sets_to_build_year_failed",
            year: yearOfRow(yearRows[0].yearValue),
            error: e instanceof Error ? e.name : "unknown",
          }),
        );
        failures.push(e);
        return { sets: [], total: 0, remaining: 0, truncated: true };
      }
    });
    const total = parts.reduce((sum, part) => sum + part.total, 0);
    // An empty list means "nothing to build", which an unread year cannot say.
    if (total === 0 && failures.length > 0) throw failures[0];
    const remaining = parts.reduce((sum, part) => sum + part.remaining, 0);
    const page = newestSets(parts.flatMap((part) => part.sets));
    const more = remaining > page.length;
    return {
      sets: page.map(({ setId, label, sportLabel }) => ({ setId, label, sportLabel })),
      total,
      capped: more,
      ...(more ? { nextCursor: encodeCursor(page[page.length - 1]) } : {}),
      truncated: plan.truncated || parts.some((part) => part.truncated),
      sports: plan.sports,
      years: plan.years,
    };
  },
});

/** A year word in a search: "2024", "2026-27". The collection search's own. */
const YEAR_WORD = /^\d{4}(-\d{2}|-\d{4})?$/;

/**
 * NEO-1142 — find a set by name, built or not, with or without marketplace ids.
 * Matched as the collection's set search matches (`collectionCatalog.suggest`):
 * the set-name index on the words that are no year, then every word held by the
 * brand, set name or sport (never the brand-unknown row's name), and every year
 * word naming the set's year or season. It keeps the sets with no cards, which
 * that search hides. Names only; no marketplace id is returned.
 *
 * `truncated`: more may match than were returned, so add words to narrow it.
 * One read on demand; nothing subscribes.
 */
export const search = query({
  args: {
    query: v.string(),
    // A string, not `v.id`, as `setsToBuild`'s: an id that names no sport finds nothing.
    sportId: v.optional(v.string()),
  },
  returns: v.object({
    sets: v.array(v.object(listedSetFields)),
    truncated: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const text = clampSearchQuery(args.query).replace(/["\u201c\u201d]/g, " ").trim();
    const tokens = text.toLowerCase().split(/\s+/).filter(Boolean);
    const years = tokens.filter((token) => YEAR_WORD.test(token));
    const words = tokens.filter((token) => !YEAR_WORD.test(token));
    if (text.length < MIN_QUERY_CHARS || words.length === 0) return { sets: [], truncated: false };

    const hits = await ctx.db
      .query("selectorOptions")
      .withSearchIndex("search_value", (q) =>
        q.search("value", words.join(" ")).eq("level", "setName"),
      )
      .take(SET_SEARCH_SCAN);

    const reader = new CatalogReader(ctx);
    const sets: { setId: Id<"selectorOptions">; label: string; sportLabel: string }[] = [];
    let truncated = hits.length === SET_SEARCH_SCAN;
    for (const hit of hits) {
      const ref = await reader.setRef(hit._id);
      const chain = await reader.chain(hit._id);
      if (!ref || !chain) continue;
      if (args.sportId !== undefined && ref.sport?._id !== args.sportId) continue;
      const brand = ref.manufacturerBrandUnknown ? "" : (ref.manufacturer?.name ?? "");
      const haystack = [brand, ref.name, ref.sport?.name ?? ""].join(" ").toLowerCase();
      if (!words.every((word) => haystack.includes(word))) continue;
      const season = ref.season.toLowerCase();
      const yearName = ref.year?.name.toLowerCase() ?? "";
      if (!years.every((y) => y === yearName || y === season || season.startsWith(y))) continue;
      if (sets.length === SET_SEARCH_LIMIT) {
        truncated = true;
        break;
      }
      sets.push({
        setId: hit._id,
        // The list's own label: the Set Builder's year, brand, set name.
        label: ["year", "manufacturer", "setName"]
          .map((level) => chain.get(level as "year" | "manufacturer" | "setName")?.value)
          .filter(Boolean)
          .join(" "),
        sportLabel: ref.sport?.name ?? "",
      });
    }
    return { sets, truncated };
  },
});

/**
 * NEO-1159 — set the oldest year Sets to Build and the nightly new-set check
 * cover. One value for every sport, upserted on the one settings row. It must
 * be one of the years the list offers (`yearOptions`), none of them after the
 * current UTC year.
 */
export const setOldestYear = mutation({
  args: { year: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    if (!Number.isInteger(args.year)) {
      throw new ConvexError("The oldest year has to be a whole year.");
    }
    const range = await readYearRange(ctx);
    if (args.year > range.newest) {
      throw new ConvexError("The oldest year can't be after this year.");
    }
    const bsc = await readBscSportYears(ctx);
    const options = yearOptions(bsc.sports.flatMap((entry) => entry.years), range);
    if (args.year < options[options.length - 1]) {
      throw new ConvexError("NeonBinder has no year that old.");
    }

    const value = { oldestYear: args.year, updatedAt: Date.now(), updatedBy: userId };
    const row = await ctx.db.query("setsToBuildSettings").first();
    if (row) await ctx.db.patch(row._id, value);
    else await ctx.db.insert("setsToBuildSettings", value);
    return null;
  },
});

/** The range in effect, for the nightly new-set check. */
export const yearRange = internalQuery({
  args: {},
  returns: v.object({ oldest: v.number(), newest: v.number() }),
  handler: async (ctx) => readYearRange(ctx),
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
