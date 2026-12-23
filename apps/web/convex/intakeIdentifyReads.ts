/**
 * NEO-939 — what a pair's check reads: whether the check is still wanted, the
 * cards the pair could be, and the versions a model is asked about. Internal
 * only, and nothing here writes (`intakeIdentify.ts` does).
 *
 * SCHEDULED WORK HAS NO CALLER, so `loadIntakeCheck` re-verifies the owner, the
 * run, the pair and both sides at every step, on the reads and on the writes.
 *
 * The find is a port of the locked matching run; its rules are
 * `lib/intakeFind.ts`. Every read is bounded, and one that overflows is
 * "lookupFailed": a cut-off list is never ranked.
 */

import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, type QueryCtx } from "./_generated/server";
import { playerCardMatchKeys } from "./cardMatchKeys";
import { MAX_CHECK_VERSIONS, MAX_VERSION_LABEL_CHARS } from "./lib/intakeModels";
import {
  FIND_PLAYER_SEARCH_LIMIT,
  FIND_TEXT_SEARCH_LIMIT,
  findLookupNames,
  findTextQueries,
  numberKey,
  numberTail,
  playerAnswersName,
  rankIntakeFind,
  scoreCardNumber,
  type IntakeFindHit,
} from "./lib/intakeFind";
import type { IntakeFound, IntakeVersion } from "./lib/intakeVerdict";
import { validPrintRun } from "./lib/variantPrintRun";
import { intakePairReadValidator } from "./schema";

/** Key rows one player and number (or tail) read may hold. */
export const FIND_MAX_KEY_ROWS_PER_READ = 2000;
/** Key rows one find may read in all. */
export const FIND_MAX_KEY_ROWS = 12_000;
/** Candidate cards one find may open. */
export const FIND_MAX_CARDS = 2000;
/** Rows walked from a card's row up to its sport. */
const MAX_DEPTH = 16;

// ───────────────────────────────────────────────────────────────────────────
// Is this check still wanted?
// ───────────────────────────────────────────────────────────────────────────

export type IntakeCheckGuard =
  /** Superseded, deleted, or the pair no longer reads as the row does. */
  | { kind: "gone" }
  /** An owner check failed. */
  | { kind: "refused"; row: Doc<"intakeMatches">; wide: boolean }
  /** Saved or set aside: nothing may be written over it. */
  | { kind: "answered"; row: Doc<"intakeMatches"> }
  | {
      kind: "live";
      row: Doc<"intakeMatches">;
      run: Doc<"intakeRuns">;
      /** Above a single checklist: the check decides the match. */
      wide: boolean;
      front: Doc<"placeholderImages">;
      back: Doc<"placeholderImages">;
    };

/** A run above a single checklist, or a pair told to look wider. */
export function isWideCheck(
  run: Pick<Doc<"intakeRuns">, "variantId" | "scope">,
  row: Pick<Doc<"intakeMatches">, "scope">,
): boolean {
  return run.variantId === undefined && (row.scope ?? run.scope) !== undefined;
}

/**
 * The check `attempt` of one pair, as it stands now. "failed" still counts as
 * running: the stuck timer may have given up on a job that was only queued, and
 * that job's answer corrects it.
 */
export async function loadIntakeCheck(
  ctx: Pick<QueryCtx, "db">,
  matchId: Id<"intakeMatches">,
  attempt: number,
): Promise<IntakeCheckGuard> {
  const row = await ctx.db.get(matchId);
  if (!row || row.checkAttempt !== attempt) return { kind: "gone" };
  if (row.checkState !== "pending" && row.checkState !== "failed") return { kind: "gone" };
  if (row.savedAt !== undefined || row.setAside) return { kind: "answered", row };
  const run = await ctx.db.get(row.runId);
  if (!run) return { kind: "gone" };
  const wide = isWideCheck(run, row);
  const refused: IntakeCheckGuard = { kind: "refused", row, wide };
  if (run.userId !== row.userId) return refused;
  const pair = await ctx.db.get(row.pairId);
  if (!pair) return { kind: "gone" };
  if (pair.jobId !== run.jobId) return refused;
  // Swapped or re-paired: the sync will say what to check now.
  if (pair.frontIndex !== row.frontIndex || pair.backIndex !== row.backIndex) return { kind: "gone" };
  const job = await ctx.db
    .query("placeholderJobs")
    .withIndex("by_job", (q) => q.eq("jobId", run.jobId))
    .first();
  if (!job || job.userId !== run.userId) return refused;
  const side = (entryIndex: number) =>
    ctx.db
      .query("placeholderImages")
      .withIndex("by_job_and_index", (q) => q.eq("jobId", run.jobId).eq("entryIndex", entryIndex))
      .first();
  const front = await side(row.frontIndex);
  const back = await side(row.backIndex);
  if (front?.userId !== run.userId || back?.userId !== run.userId) return refused;
  return { kind: "live", row, run, wide, front, back };
}

export async function pairCheckOf(
  ctx: Pick<QueryCtx, "db">,
  matchId: Id<"intakeMatches">,
): Promise<Doc<"intakePairChecks"> | null> {
  return await ctx.db
    .query("intakePairChecks")
    .withIndex("by_match", (q) => q.eq("matchId", matchId))
    .first();
}

export const checkContext = internalQuery({
  args: { matchId: v.id("intakeMatches"), attempt: v.number() },
  returns: v.union(
    v.object({ kind: v.literal("gone") }),
    v.object({ kind: v.literal("refused") }),
    v.object({ kind: v.literal("answered") }),
    v.object({
      kind: v.literal("live"),
      wide: v.boolean(),
      byUser: v.boolean(),
      ownerId: v.string(),
      jobId: v.string(),
      frontIndex: v.number(),
      backIndex: v.number(),
      frontEditVersion: v.optional(v.number()),
      backEditVersion: v.optional(v.number()),
      /** The read already made for these photos, if any. */
      read: v.optional(intakePairReadValidator),
      border: v.optional(v.array(v.number())),
      /** The find has been applied for this attempt. */
      found: v.boolean(),
      /** Haiku has answered and the pair went on to Sonnet. */
      passedToSonnet: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const check = await loadIntakeCheck(ctx, args.matchId, args.attempt);
    if (check.kind !== "live") return { kind: check.kind };
    const stored = await pairCheckOf(ctx, args.matchId);
    return {
      kind: "live" as const,
      wide: check.wide,
      byUser: check.row.byUser === true,
      ownerId: check.run.userId,
      jobId: check.run.jobId,
      frontIndex: check.row.frontIndex,
      backIndex: check.row.backIndex,
      frontEditVersion: check.front.edit?.version,
      backEditVersion: check.back.edit?.version,
      read: stored?.read,
      border: stored?.border,
      found: stored?.versions !== undefined,
      passedToSonnet: stored?.sure !== undefined,
    };
  },
});

// ───────────────────────────────────────────────────────────────────────────
// The find
// ───────────────────────────────────────────────────────────────────────────

type CatalogRow = Doc<"selectorOptions">;

/** Catalog rows, each read once per query. */
function catalogReader(ctx: Pick<QueryCtx, "db">) {
  const rows = new Map<Id<"selectorOptions">, CatalogRow | null>();
  const row = async (id: Id<"selectorOptions">): Promise<CatalogRow | null> => {
    let held = rows.get(id);
    if (held === undefined) rows.set(id, (held = await ctx.db.get(id)));
    return held;
  };
  /** The row and every row above it, the row first. */
  const chain = async (id: Id<"selectorOptions">): Promise<CatalogRow[]> => {
    const out: CatalogRow[] = [];
    let cursor: Id<"selectorOptions"> | undefined = id;
    while (cursor && out.length < MAX_DEPTH) {
      const found: CatalogRow | null = await row(cursor);
      if (!found) break;
      out.push(found);
      cursor = found.parentId;
    }
    return out;
  };
  return { row, chain };
}

type Read = NonNullable<Doc<"intakePairChecks">["read"]>;
type Scope = NonNullable<Doc<"intakeRuns">["scope"]>;

/** `IntakeFound` as a query may return it: an absent print run is left out, never null. */
type Found =
  | Exclude<IntakeFound, { kind: "found" }>
  | {
      kind: "found";
      setId: string;
      versions: Array<
        IntakeVersion & { printRun?: number; cards: Array<{ cardId: string; printRun?: number }> }
      >;
    };

function overflow(limit: string): Found {
  console.warn(JSON.stringify({ msg: "intake_find_overflow", limit }));
  return { kind: "lookupFailed" };
}

/**
 * The versions a read pair could be, inside `scope`: a row at any level (the
 * row and everything beneath it) or any sport.
 */
export async function findIntakeCard(
  ctx: Pick<QueryCtx, "db">,
  read: Read,
  scope: Scope,
): Promise<Found> {
  const catalog = catalogReader(ctx);

  let pickId: Id<"selectorOptions"> | null = null;
  let pickSetId: Id<"selectorOptions"> | undefined;
  let pickSportId: Id<"selectorOptions"> | undefined;
  if (scope.kind === "row") {
    const above = await catalog.chain(scope.rowId);
    if (above.length === 0) return { kind: "notFound" };
    pickId = scope.rowId;
    pickSetId = above.find((r) => r.level === "setName")?._id;
    pickSportId = above.find((r) => r.level === "sport")?._id;
  }
  const insidePick = async (rowId: Id<"selectorOptions">) =>
    pickId === null || (await catalog.chain(rowId)).some((r) => r._id === pickId);

  const cards = new Map<Id<"cardChecklist">, Doc<"cardChecklist"> | null>();
  const hits = new Map<Id<"cardChecklist">, IntakeFindHit>();
  const readNumber = read.cardNumber;

  /** Keep a card that is inside the pick and whose number agrees. */
  const consider = async (card: Doc<"cardChecklist">) => {
    if (hits.has(card._id)) return;
    const score = scoreCardNumber(readNumber, card.cardNumber);
    if (score === 0) return;
    const above = await catalog.chain(card.selectorOptionId);
    if (pickId !== null && !above.some((r) => r._id === pickId)) return;
    const set = above.find((r) => r.level === "setName");
    if (!set) return;
    hits.set(card._id, {
      cardId: card._id,
      versionId: card.selectorOptionId,
      setId: set._id,
      setName: set.value,
      setYear: above.find((r) => r.level === "year")?.value ?? "",
      score,
    });
  };

  // 1. Players answering the read names.
  const players = new Set<Id<"players">>();
  for (const name of new Set(findLookupNames(read.names))) {
    const near = await ctx.db
      .query("players")
      .withSearchIndex("search_name", (q) => q.search("name", name))
      .take(FIND_PLAYER_SEARCH_LIMIT);
    for (const player of near) {
      if (playerAnswersName(name, player)) players.add(player._id);
    }
  }

  // 2. Their cards inside the pick whose number agrees: by full key and by tail.
  const wantKey = numberKey(readNumber);
  const wantTail = numberTail(readNumber);
  let keyRows = 0;
  // An empty number has no tail to agree on (`scoreCardNumber`).
  const reads = [
    { by: "number" as const, value: wantKey },
    ...(wantKey ? [{ by: "tail" as const, value: wantTail }] : []),
  ];
  for (const playerId of players) {
    for (const wanted of reads) {
      const rows = await playerCardMatchKeys(ctx, {
        ...wanted,
        playerId,
        setId: pickSetId,
        limit: FIND_MAX_KEY_ROWS_PER_READ + 1,
      });
      if (rows.length > FIND_MAX_KEY_ROWS_PER_READ) return overflow("keyRowsPerRead");
      keyRows += rows.length;
      if (keyRows > FIND_MAX_KEY_ROWS) return overflow("keyRows");
      for (const key of rows) {
        // One card can hold two key rows until the verify walk runs.
        if (cards.has(key.cardId) || !(await insidePick(key.checklistId))) continue;
        if (cards.size >= FIND_MAX_CARDS) return overflow("cards");
        const card = await ctx.db.get(key.cardId);
        cards.set(key.cardId, card);
        if (card) await consider(card);
      }
    }
  }

  // 3. Only when that found nothing: the text search, same number rule.
  if (hits.size === 0) {
    for (const text of new Set(findTextQueries(read.names, readNumber))) {
      const near = await ctx.db
        .query("cardChecklist")
        .withSearchIndex("search_listing_description", (q) => {
          const search = q.search("listingDescription", text);
          return pickSportId ? search.eq("sportId", pickSportId) : search;
        })
        .take(FIND_TEXT_SEARCH_LIMIT);
      for (const card of near) {
        cards.set(card._id, card);
        await consider(card);
      }
    }
  }

  const ranking = rankIntakeFind(read, [...hits.values()]);
  if (ranking.kind !== "found") return ranking;

  const versions: Extract<Found, { kind: "found" }>["versions"] = [];
  for (const { versionId, cardIds } of ranking.versions) {
    const row = await catalog.row(versionId as Id<"selectorOptions">);
    if (!row) continue;
    versions.push({
      versionId,
      level: row.level,
      title: row.value,
      printRun: row.printRun,
      cards: cardIds.map((cardId) => ({
        cardId,
        printRun: cards.get(cardId as Id<"cardChecklist">)?.printRun,
      })),
    });
  }
  return { kind: "found", setId: ranking.setId, versions };
}

export const versionValidator = v.object({
  versionId: v.string(),
  level: v.string(),
  title: v.string(),
  printRun: v.optional(v.number()),
  cards: v.array(v.object({ cardId: v.string(), printRun: v.optional(v.number()) })),
});

export const findForCheck = internalQuery({
  args: { matchId: v.id("intakeMatches"), attempt: v.number() },
  returns: v.union(
    v.null(),
    v.object({ kind: v.literal("lookupFailed") }),
    v.object({ kind: v.literal("notFound") }),
    v.object({ kind: v.literal("tie"), setIds: v.array(v.string()) }),
    v.object({ kind: v.literal("found"), setId: v.string(), versions: v.array(versionValidator) }),
  ),
  handler: async (ctx, args) => {
    const check = await loadIntakeCheck(ctx, args.matchId, args.attempt);
    if (check.kind !== "live" || !check.wide) return null;
    const read = (await pairCheckOf(ctx, args.matchId))?.read;
    const scope = check.row.scope ?? check.run.scope;
    if (!read || !scope) return null;
    return await findIntakeCard(ctx, read, scope);
  },
});

// ───────────────────────────────────────────────────────────────────────────
// What a model is asked about
// ───────────────────────────────────────────────────────────────────────────

/** The route refuses control and format characters: a label is one line. */
const NOT_ONE_LINE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

/**
 * A version's label as the locked run built it: the row titles from the set's
 * child down to the version, then the version row's print run.
 */
export function versionLabel(
  titlesFromSet: ReadonlyArray<string>,
  printRun: number | undefined,
): string {
  const run = validPrintRun(printRun);
  const label = `${titlesFromSet.join(" > ")}${run === undefined ? "" : ` (numbered /${run})`}`
    .replace(NOT_ONE_LINE, " ")
    .trim();
  return [...label].slice(0, MAX_VERSION_LABEL_CHARS).join("");
}

export const versionCheckInputs = internalQuery({
  args: { matchId: v.id("intakeMatches"), attempt: v.number() },
  returns: v.union(
    v.null(),
    v.object({
      setId: v.id("selectorOptions"),
      versions: v.array(
        v.object({ ...versionValidator.fields, label: v.string() }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    const check = await loadIntakeCheck(ctx, args.matchId, args.attempt);
    if (check.kind !== "live" || !check.wide) return null;
    const stored = (await pairCheckOf(ctx, args.matchId))?.versions ?? [];
    const catalog = catalogReader(ctx);
    // A card's version is its own row.
    const byRow = new Map<Id<"selectorOptions">, Doc<"cardChecklist">[]>();
    for (const cardId of stored) {
      const card = await ctx.db.get(cardId);
      if (!card) continue;
      const held = byRow.get(card.selectorOptionId);
      if (held) held.push(card);
      else byRow.set(card.selectorOptionId, [card]);
    }
    let setId: Id<"selectorOptions"> | undefined;
    const versions = [];
    // Sorted, so both model tiers are shuffled from one order.
    for (const rowId of [...byRow.keys()].sort()) {
      if (versions.length > MAX_CHECK_VERSIONS) break;
      const above = await catalog.chain(rowId);
      const set = above.findIndex((r) => r.level === "setName");
      if (set < 0) continue;
      setId ??= above[set]._id;
      const row = above[0];
      versions.push({
        versionId: rowId as string,
        level: row.level as string,
        title: row.value,
        printRun: row.printRun,
        cards: byRow.get(rowId)!.map((c) => ({ cardId: c._id as string, printRun: c.printRun })),
        label: versionLabel(
          above.slice(0, set).map((r) => r.value).reverse(),
          row.printRun,
        ),
      });
    }
    return setId ? { setId, versions } : null;
  },
});
