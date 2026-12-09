/**
 * NEO-325 — the Base match probe: the server half of the PARALLEL Reconcile
 * dialog's check that an unmatched marketplace set really is a parallel of
 * NB's saved Base (Jason, 2026-10-09).
 *
 * The client compares each unmatched marketplace set's card count and first
 * card (number + player) with the Base's, and puts a set that disagrees behind
 * a toggle. Everything here only READS the catalog: the NB Base's signature,
 * and a summary of each marketplace set fetched by its own id. No catalog row
 * (selector option, card, player, team) is written, and the comparison itself
 * is the client's. The marketplace token path is the one exception, the same
 * one every checklist fetch has: reading a token may refresh it, and a 401
 * re-auth goes through `credentials.refreshSiteTokenAfterRejection`, so the
 * user's credential status (`userProfiles.siteCredentials`: the credential
 * lock, `needsReauth`) can be updated along the way.
 *
 * ## The invariant, here
 *
 *   - No marketplace request is built from an NB display name. The Base and
 *     the parallel type are found by their kind, which is their title
 *     (NEO-334, `variantTypeKind` / `pickBaseVariantType`), and every
 *     marketplace request is built from
 *     ids: the SportLots set ids the client holds, the BSC `variantName` ids
 *     it holds plus the chain's own slot ids (`resolveBscFacetFilters`).
 *   - A BSC request the chain cannot scope (`missingBscChecklistScope`) is
 *     refused per id, never widened.
 *   - A paused marketplace is not contacted (NEO-287 backstop).
 *
 * ## Cost (per call)
 *
 *   - `getBaseSignatureForVariantType`: one get, ≤201 sibling reads, ≤6 chain
 *     gets and ONE byte-bounded page of the Base's cards (≤5,001 rows,
 *     `SIGNATURE_CARD_READ_BYTES`). A reactive subscription over the Base's
 *     cards.
 *   - `probeSlFirstPage`: one token read + one SportLots page per id, 8 at a
 *     time.
 *   - `probeSlCount`: one token read + a full walk per id (a 300-card set is
 *     5 pages), 8 at a time, at most `SL_PROBE_COUNT_MAX_PAGES` pages per id
 *     and `SL_PROBE_DEADLINE_MS` for the whole call.
 *   - `probeBscSets`: one chain query, one token read, then per id one BSC
 *     request per fan-out combination (usually one), sequentially, inside
 *     `BSC_PROBE_DEADLINE_MS` for the whole batch. At most
 *     one re-auth for the whole batch, through the NEO-278 backoff and the
 *     credential lock.
 */

import { ConvexError, v } from "convex/values";
import { action, internalQuery, query } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx, QueryCtx } from "./_generated/server";
import { requireAdmin } from "./auth";
import { stripNbCardNumberPrefix } from "./cardNumberPrefix";
import { variantTypeKind } from "./variantRole";
import { isTeamCardShape } from "./features/deriveCardFeatures";
import {
  MAX_INSERT_CARDS_FOR_BUILD,
  MAX_VARIANT_TYPES_PER_SET,
  linkableOf,
  pickBaseVariantType,
} from "./parallelChecklistBuild";
import { missingBscChecklistScope, resolveBscFacetFilters } from "./bscFacets";
import { isPlatformPaused, pausedSides } from "./marketplacePause";
import { liveRun } from "./marketplaceFetchCache";
import { baseRequestsOf } from "./lib/setUpBaseRequests";
import { fetchedIsVariation } from "./lib/parallelCardLink";
import { isValidWaitKey } from "./lib/marketplaceWaitWriter";
import {
  MAX_BSC_PROBE_IDS,
  MAX_BSC_PROBE_ID_LENGTH,
  MAX_SL_COUNT_IDS,
  MAX_SL_FIRST_PAGE_IDS,
  MAX_SL_PROBE_ID_LENGTH,
  SL_PROBE_ID_PATTERN,
  bscProbeResultValidator,
  checkProbeIds,
  slCountResultValidator,
  slFirstPageResultValidator,
  type BscProbeResult,
  type BscProbeSummary,
  type SlCountResult,
  type SlFirstPageResult,
  type SlListcardsSummary,
} from "./lib/baseMatchProbe";

// ---------------------------------------------------------------------------
// The NB Base's signature
// ---------------------------------------------------------------------------

/**
 * Bytes the signature's one card page may read. A query can `paginate` once,
 * so the Base's cards are one page bounded by rows AND bytes; past either the
 * answer is `tooManyCards`, as the build itself refuses past its caps. Leaves
 * 4 MiB of the 16 MiB transaction budget for the sibling and chain reads.
 */
export const SIGNATURE_CARD_READ_BYTES = 12 * 1024 * 1024;

const signatureCardValidator = v.object({
  cardNumber: v.string(),
  cardName: v.string(),
  namesOnCard: v.array(v.string()),
  isTeamCard: v.boolean(),
});
type SignatureCard = {
  cardNumber: string;
  cardName: string;
  namesOnCard: string[];
  isTeamCard: boolean;
};

export const baseSignatureValidator = v.union(
  v.object({
    status: v.literal("ok"),
    baseId: v.id("selectorOptions"),
    baseName: v.string(),
    /** The non-variation Base card with the lowest `sortOrder`. */
    first: signatureCardValidator,
    /** Non-variation Base cards holding a ref on each side. */
    perSide: v.object({ bsc: v.number(), sportlots: v.number() }),
    /**
     * Every Base card holding a ref on each side, variations included (Jason,
     * 2026-11-26: a parallel's count matches the Base's total OR the Base's
     * non-variation count).
     */
    totalPerSide: v.optional(v.object({ bsc: v.number(), sportlots: v.number() })),
    /** The prefix stripped from every card number below, when one is set. */
    cardNumberPrefix: v.optional(v.string()),
    /** Every non-variation Base card, in `sortOrder`. At most 5,000. */
    cards: v.array(signatureCardValidator),
  }),
  v.object({
    status: v.union(
      v.literal("notParallelType"),
      v.literal("noBase"),
      v.literal("manyBases"),
      v.literal("tooManyCards"),
    ),
  }),
  v.object({
    status: v.literal("noCards"),
    /**
     * NEO-681 — present (and `true`) only when the Base has no cards AND the set
     * has a Set Up run: the Base's cached marketplace cards can stand in
     * (`baseSignatureFromCache`). Absent in every other case, so a set with no
     * run answers exactly what it always did.
     */
    setUpRun: v.optional(v.literal(true)),
  }),
);

type BaseSignature =
  | {
      status: "ok";
      baseId: Id<"selectorOptions">;
      baseName: string;
      first: SignatureCard;
      perSide: { bsc: number; sportlots: number };
      totalPerSide?: { bsc: number; sportlots: number };
      cardNumberPrefix?: string;
      cards: SignatureCard[];
    }
  | {
      status: "notParallelType" | "noBase" | "manyBases" | "tooManyCards";
    }
  | { status: "noCards"; setUpRun?: true };

/** The deepest `metadata.cardNumberPrefix` on `row`'s chain, root to row. */
async function deepestCardNumberPrefix(
  ctx: { db: QueryCtx["db"] },
  row: Doc<"selectorOptions">,
): Promise<string | undefined> {
  const chain: Array<Doc<"selectorOptions">> = [row];
  let parentId = row.parentId;
  // A chain is sport → year → manufacturer → setName → variantType; the
  // bound only stops a corrupt parent loop.
  for (let i = 0; parentId && i < 10; i++) {
    const parent: Doc<"selectorOptions"> | null = await ctx.db.get(parentId);
    if (!parent) break;
    chain.unshift(parent);
    parentId = parent.parentId;
  }
  let prefix: string | undefined;
  for (const r of chain) {
    const p = r.metadata?.cardNumberPrefix;
    if (p) prefix = p;
  }
  return prefix;
}

/**
 * The NB Base a PARALLEL variant type is built from, reduced to what the
 * Reconcile dialog compares a marketplace set against. Reads only.
 *
 * `variantTypeId` must be a variantType of kind `"parallel"` (titled
 * "Parallel" / "Parallels"; `notParallelType` otherwise). Its Base is the
 * exactly-one sibling titled "Base" (`noBase`, `manyBases`); a set with more variant types than the
 * lookup reads is `manyBases` too, because an unread row could be a second
 * Base. Cards over 5,000, or over `SIGNATURE_CARD_READ_BYTES`, are
 * `tooManyCards`; a Base with no non-variation card is `noCards`.
 */
/**
 * The Base a PARALLEL variant type is built from, or the status that says why
 * there is none: the first half of `getBaseSignatureForVariantType`, shared
 * with `baseSignatureFromCache` so both find the Base by one rule.
 */
async function findBaseOfParallelType(
  ctx: { db: QueryCtx["db"] },
  variantTypeId: Id<"selectorOptions">,
): Promise<
  | { base: Doc<"selectorOptions">; setNameId: Id<"selectorOptions"> }
  | { status: "notParallelType" | "noBase" | "manyBases" }
> {
  const row = await ctx.db.get(variantTypeId);
  if (!row || row.level !== "variantType" || variantTypeKind(row) !== "parallel") {
    return { status: "notParallelType" };
  }
  const setNameId = row.parentId;
  if (!setNameId) return { status: "noBase" };

  const siblings = await ctx.db
    .query("selectorOptions")
    .withIndex("by_level_and_parent", (q) =>
      q.eq("level", "variantType").eq("parentId", setNameId),
    )
    .take(MAX_VARIANT_TYPES_PER_SET + 1);
  if (siblings.length > MAX_VARIANT_TYPES_PER_SET) {
    return { status: "manyBases" };
  }
  const picked = pickBaseVariantType(siblings);
  if ("blockedReason" in picked) {
    return {
      status: siblings.some((s) => variantTypeKind(s) === "base")
        ? "manyBases"
        : "noBase",
    };
  }
  return { base: picked.base, setNameId };
}

export const getBaseSignatureForVariantType = query({
  args: { variantTypeId: v.id("selectorOptions") },
  returns: baseSignatureValidator,
  handler: async (ctx, args): Promise<BaseSignature> => {
    await requireAdmin(ctx);
    const found = await findBaseOfParallelType(ctx, args.variantTypeId);
    if ("status" in found) return { status: found.status };
    const base = found.base;

    const page = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", base._id))
      .paginate({
        numItems: MAX_INSERT_CARDS_FOR_BUILD + 1,
        cursor: null,
        maximumBytesRead: SIGNATURE_CARD_READ_BYTES,
      });
    if (!page.isDone || page.page.length > MAX_INSERT_CARDS_FOR_BUILD) {
      return { status: "tooManyCards" };
    }

    const prefix = await deepestCardNumberPrefix(ctx, base);
    const perSide = { bsc: 0, sportlots: 0 };
    const totalPerSide = { bsc: 0, sportlots: 0 };
    const kept: Array<{ sortOrder: number; card: SignatureCard }> = [];
    for (const card of page.page) {
      const linkable = linkableOf(card);
      if (card.platformData?.bsc?.ref) totalPerSide.bsc++;
      if (card.platformData?.sportlots?.ref) totalPerSide.sportlots++;
      if (linkable.isVariation) continue;
      if (card.platformData?.bsc?.ref) perSide.bsc++;
      if (card.platformData?.sportlots?.ref) perSide.sportlots++;
      kept.push({
        sortOrder: card.sortOrder,
        card: {
          cardNumber: stripNbCardNumberPrefix(linkable.cardNumber, prefix),
          cardName: linkable.cardName,
          namesOnCard: linkable.namesOnCard,
          isTeamCard: linkable.isTeamCard,
        },
      });
    }
    if (kept.length === 0) {
      return (await liveRun(ctx, found.setNameId))
        ? { status: "noCards", setUpRun: true }
        : { status: "noCards" };
    }
    // Stable: equal `sortOrder`s keep index (creation) order.
    kept.sort((a, b) => a.sortOrder - b.sortOrder);
    const cards = kept.map((k) => k.card);

    return {
      status: "ok",
      baseId: base._id,
      baseName: base.value,
      first: cards[0],
      perSide,
      totalPerSide,
      ...(prefix ? { cardNumberPrefix: prefix } : {}),
      cards,
    };
  },
});

// ---------------------------------------------------------------------------
// SportLots
// ---------------------------------------------------------------------------

/**
 * The first page of each SportLots set: its first non-variation row (SL's
 * listing order), how many non-variation rows the page held, and whether it
 * held any row at all. At most 32 distinct ids per call, each a numeric
 * SportLots set id (refused above); one cookie read for the whole batch.
 * Writes no catalog row; the cookie read may update credential status, as
 * every SportLots fetch's does.
 */
export const probeSlFirstPage = action({
  args: {
    setIds: v.array(v.string()),
    // NEO-681 — the parallel variant type the dialog is open on. Read only to
    // find the set's Set Up run, whose kept walks answer instead of SportLots.
    // Absent, or no run: every id is walked, as before.
    variantTypeId: v.optional(v.id("selectorOptions")),
  },
  returns: v.array(slFirstPageResultValidator),
  handler: async (ctx, args): Promise<SlFirstPageResult[]> => {
    await requireAdmin(ctx);
    const setIds = checkProbeIds(args.setIds, {
      max: MAX_SL_FIRST_PAGE_IDS,
      maxLength: MAX_SL_PROBE_ID_LENGTH,
      pattern: SL_PROBE_ID_PATTERN,
    });
    if (setIds.length === 0) return [];
    if (isPlatformPaused("sportlots")) {
      return setIds.map((id) => ({ id, status: "failed" as const, kind: "refused" as const }));
    }
    const cacheSetId = await cacheSetOfVariantType(ctx, args.variantTypeId);
    const summaries: SlListcardsSummary[] = await ctx.runAction(
      internal.adapters.sportlots.probeSlListcardsBatch,
      { setIds, mode: "firstPage", ...(cacheSetId ? { cacheSetId } : {}) },
    );
    return summaries.map((s): SlFirstPageResult =>
      s.status === "ok"
        ? {
            id: s.id,
            status: "ok",
            ...(s.first ? { first: s.first } : {}),
            nonVariationRowsOnPage: s.nonVariationRows,
            pageHadRows: s.rows > 0,
          }
        : s,
    );
  },
});

/**
 * Each SportLots set walked in full: its non-variation row count and the
 * pages read. At most 8 distinct ids per call, each a numeric SportLots set
 * id (refused above); one cookie read for the whole batch. A set longer than
 * `SL_PROBE_COUNT_MAX_PAGES`, or not finished inside `SL_PROBE_DEADLINE_MS`,
 * is `failed` / `timeout`, never a count. Writes no catalog row; the cookie
 * read may update credential status, as every SportLots fetch's does.
 */
export const probeSlCount = action({
  args: {
    setIds: v.array(v.string()),
    // NEO-681 — see `probeSlFirstPage.variantTypeId`.
    variantTypeId: v.optional(v.id("selectorOptions")),
  },
  returns: v.array(slCountResultValidator),
  handler: async (ctx, args): Promise<SlCountResult[]> => {
    await requireAdmin(ctx);
    const setIds = checkProbeIds(args.setIds, {
      max: MAX_SL_COUNT_IDS,
      maxLength: MAX_SL_PROBE_ID_LENGTH,
      pattern: SL_PROBE_ID_PATTERN,
    });
    if (setIds.length === 0) return [];
    if (isPlatformPaused("sportlots")) {
      return setIds.map((id) => ({ id, status: "failed" as const, kind: "refused" as const }));
    }
    const cacheSetId = await cacheSetOfVariantType(ctx, args.variantTypeId);
    const summaries: SlListcardsSummary[] = await ctx.runAction(
      internal.adapters.sportlots.probeSlListcardsBatch,
      { setIds, mode: "count", ...(cacheSetId ? { cacheSetId } : {}) },
    );
    return summaries.map((s): SlCountResult =>
      s.status === "ok"
        ? { id: s.id, status: "ok", count: s.nonVariationRows, pages: s.pages }
        : s,
    );
  },
});

// ---------------------------------------------------------------------------
// BuySportsCards
// ---------------------------------------------------------------------------

/**
 * Each BSC `variantName` id, fetched under the parallel variant type's own
 * chain: the chain's slot ids (`resolveBscFacetFilters`) with `variantName`
 * set to that one id. An id whose request would lack a required facet
 * (`missingBscChecklistScope`) is `refused` without a request. At most 4
 * distinct ids per call (refused above); one token read for the whole batch.
 * `count` is non-variation cards; `first` the first non-variation card in
 * BSC's order. Writes no catalog row; the token read and a 401's single
 * re-auth may update credential status, as every BSC checklist fetch's do.
 */
export const probeBscSets = action({
  args: {
    variantTypeId: v.id("selectorOptions"),
    variantNameIds: v.array(v.string()),
    // PR 451 (NEO-487) — the client's run key for "Waiting on
    // BuySportsCards…" (`marketplaceWaits`), passed to the batch so its
    // recorder emits wait edges. Shape-checked after the admin gate; never
    // sent to BSC.
    waitKey: v.optional(v.string()),
  },
  returns: v.array(bscProbeResultValidator),
  handler: async (ctx, args): Promise<BscProbeResult[]> => {
    await requireAdmin(ctx);
    if (args.waitKey !== undefined && !isValidWaitKey(args.waitKey)) {
      throw new ConvexError("probeBscSets: waitKey must be 1-64 letters, digits, _ or -.");
    }
    const ids = checkProbeIds(args.variantNameIds, {
      max: MAX_BSC_PROBE_IDS,
      maxLength: MAX_BSC_PROBE_ID_LENGTH,
    });
    if (ids.length === 0) return [];
    if (isPlatformPaused("buysportscards")) {
      return ids.map((id) => ({ id, status: "failed" as const, kind: "refused" as const }));
    }

    const chain = await ctx.runQuery(api.selectorOptions.getAncestorChain, {
      id: args.variantTypeId,
    });
    const leaf = chain[chain.length - 1];
    if (
      !leaf ||
      leaf._id !== args.variantTypeId ||
      leaf.level !== "variantType" ||
      variantTypeKind(leaf) !== "parallel"
    ) {
      return ids.map((id) => ({ id, status: "refused" as const }));
    }
    const { filters } = resolveBscFacetFilters(chain);
    // NEO-681 — the chain's set, when it has a live Set Up run: its kept
    // requests answer instead of BSC (the adapter validates it again).
    const chainSetId = chain.find((ancestor) => ancestor.level === "setName")?._id;
    const cacheSetId = chainSetId
      ? ((await ctx
          .runQuery(internal.marketplaceFetchCache.liveSet, { setId: chainSetId })
          .catch(() => null)) ?? undefined)
      : undefined;

    const results = new Map<string, BscProbeResult>();
    const requests: Array<{ id: string; facetFilters: Record<string, string[]> }> = [];
    for (const id of ids) {
      const facetFilters = { ...filters, variantName: [id] };
      if (missingBscChecklistScope(facetFilters).length > 0) {
        results.set(id, { id, status: "refused" });
        continue;
      }
      requests.push({ id, facetFilters });
    }
    if (requests.length > 0) {
      const summaries: BscProbeSummary[] = await ctx.runAction(
        internal.adapters.buysportscards.probeBscChecklistBatch,
        {
          requests,
          ...(args.waitKey !== undefined ? { waitKey: args.waitKey } : {}),
          ...(cacheSetId ? { cacheSetId } : {}),
        },
      );
      for (const s of summaries) results.set(s.id, s);
    }
    return ids.map(
      (id): BscProbeResult =>
        results.get(id) ?? { id, status: "failed", kind: "unknown" },
    );
  },
});

// ---------------------------------------------------------------------------
// NEO-681 — the Base check before the Base is built
// ---------------------------------------------------------------------------
//
// Jason: "I should be able to check against base by using the cache for its
// cards and the built card in NB to compare for Base." Once the Base is built
// its cards are NB's own and `getBaseSignatureForVariantType` reads them. Before
// that (the Set Up wizard's Reconcile steps run before Go) the Base's cards are
// the marketplace's: the ones the Fetch step already kept in the set's fetch
// cache, or, when that line has not been fetched yet, fetched once now and kept
// for the build. Everything below is read-only on the catalog.

/** The set's id when it has a live Set Up run, for the probe's `cacheSetId`. */
export const cacheSetOf = internalQuery({
  args: { variantTypeId: v.id("selectorOptions") },
  returns: v.union(v.id("selectorOptions"), v.null()),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.variantTypeId);
    if (!row || row.level !== "variantType" || !row.parentId) return null;
    return (await liveRun(ctx, row.parentId)) ? row.parentId : null;
  },
});

/** The probe's set, or undefined (no id, no run, or the lookup failed). */
async function cacheSetOfVariantType(
  ctx: Pick<ActionCtx, "runQuery">,
  variantTypeId: Id<"selectorOptions"> | undefined,
): Promise<Id<"selectorOptions"> | undefined> {
  if (!variantTypeId) return undefined;
  try {
    return (
      (await ctx.runQuery(internal.baseMatchProbe.cacheSetOf, { variantTypeId })) ?? undefined
    );
  } catch {
    return undefined;
  }
}

/** What `baseSignatureFromCache` needs from the database, read in one query. */
export const baseCacheContext = internalQuery({
  args: { variantTypeId: v.id("selectorOptions") },
  returns: v.union(
    v.object({
      status: v.union(
        v.literal("notParallelType"),
        v.literal("noBase"),
        v.literal("manyBases"),
        v.literal("noRun"),
      ),
    }),
    v.object({
      status: v.literal("ready"),
      setId: v.id("selectorOptions"),
      baseId: v.id("selectorOptions"),
      baseName: v.string(),
      cardNumberPrefix: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    const found = await findBaseOfParallelType(ctx, args.variantTypeId);
    if ("status" in found) return found;
    if (!(await liveRun(ctx, found.setNameId))) return { status: "noRun" as const };
    const prefix = await deepestCardNumberPrefix(ctx, found.base);
    return {
      status: "ready" as const,
      setId: found.setNameId,
      baseId: found.base._id,
      baseName: found.base.value,
      ...(prefix ? { cardNumberPrefix: prefix } : {}),
    };
  },
});

/** A fetched checklist card, reduced to what a signature reads. */
type FetchedBaseCard = {
  cardNumber: string;
  cardName: string;
  players?: string[];
  team?: string;
  teams?: string[];
  isVariation?: boolean;
  cardVariation?: string;
};

/**
 * Fetched cards as signature cards: the non-variation rows (`fetchedIsVariation`,
 * the reading the build's link and the probe use), in the marketplace's order,
 * each field read the way `getBaseSignatureForVariantType` reads a stored card:
 * the number with the set's prefix taken off (`stripNbCardNumberPrefix`), the
 * title, the names printed on it (the fetched players) and a team card (teams,
 * no players).
 */
function signatureCardsOf(
  cards: readonly FetchedBaseCard[],
  prefix: string | undefined,
): SignatureCard[] {
  const out: SignatureCard[] = [];
  for (const card of cards) {
    if (fetchedIsVariation(card)) continue;
    const namesOnCard = card.players ?? [];
    out.push({
      cardNumber: stripNbCardNumberPrefix(card.cardNumber, prefix),
      cardName: card.cardName,
      namesOnCard,
      isTeamCard: isTeamCardShape({
        players: namesOnCard,
        teams: [...(card.teams ?? []), ...(card.team ? [card.team] : [])],
      }),
    });
  }
  return out;
}

/**
 * The Base signature of a PARALLEL variant type, built from the Base's cached
 * marketplace cards, for a set with a Set Up run whose Base is not built yet.
 * The same shape `getBaseSignatureForVariantType` answers, so the Reconcile
 * dialog's check runs unchanged.
 *
 * The Base's requests are its own chain's (`baseRequestsOf`, the line the Fetch
 * step keeps): each is read through the adapters' cache seam, so a line already
 * fetched is replayed with no marketplace request, and one not yet fetched is
 * asked once and kept. `perSide` is each side's non-variation count (what the
 * parallel's probe count is compared with); the cards and `first` are BSC's when
 * BSC answered, else SportLots'.
 *
 * `noCards` for everything that leaves nothing to compare: no run (the
 * production Set Builder), no resolvable side, or every side failed. A failed
 * fetch is never a mismatch: the dialog just runs without the check. Writes no
 * catalog row; the token read may update credential status as any fetch does.
 */
export const baseSignatureFromCache = action({
  args: { variantTypeId: v.id("selectorOptions") },
  returns: baseSignatureValidator,
  handler: async (ctx, args): Promise<BaseSignature> => {
    await requireAdmin(ctx);
    const context = await ctx.runQuery(internal.baseMatchProbe.baseCacheContext, {
      variantTypeId: args.variantTypeId,
    });
    if (context.status === "noRun") return { status: "noCards" };
    if (context.status !== "ready") return { status: context.status };

    const chain = await ctx.runQuery(api.selectorOptions.getAncestorChain, {
      id: context.baseId,
    });
    const requests = baseRequestsOf(chain, pausedSides());

    let bscCards: SignatureCard[] = [];
    let bscTotal = 0;
    if (requests.bsc.length > 0) {
      const result = await ctx.runAction(api.adapters.buysportscards.fetchBscChecklist, {
        parentFilters: {},
        facetFilters: requests.bscFilters,
        cacheSetId: context.setId,
      });
      if (result.success) {
        bscCards = signatureCardsOf(result.cards, context.cardNumberPrefix);
        bscTotal = result.cards.length;
      }
    }

    let slCards: SignatureCard[] = [];
    let slTotal = 0;
    let slAnswered = requests.sportlots.length > 0;
    for (const radioId of requests.sportlots) {
      const result = await ctx.runAction(api.adapters.sportlots.fetchSportLotsChecklist, {
        parentFilters: {},
        platformFilters: { variantType: radioId },
        cacheSetId: context.setId,
      });
      if (!result.success) {
        // One failed walk leaves the side's count short: no count is better
        // than a wrong one, so the side is left out whole.
        slAnswered = false;
        break;
      }
      slCards.push(...signatureCardsOf(result.cards, context.cardNumberPrefix));
      slTotal += result.cards.length;
    }
    if (!slAnswered) {
      slCards = [];
      slTotal = 0;
    }

    const cards = bscCards.length > 0 ? bscCards : slCards;
    if (cards.length === 0) return { status: "noCards" };
    if (cards.length > MAX_INSERT_CARDS_FOR_BUILD) return { status: "tooManyCards" };

    return {
      status: "ok",
      baseId: context.baseId,
      baseName: context.baseName,
      first: cards[0],
      perSide: { bsc: bscCards.length, sportlots: slCards.length },
      totalPerSide: { bsc: bscTotal, sportlots: slTotal },
      ...(context.cardNumberPrefix ? { cardNumberPrefix: context.cardNumberPrefix } : {}),
      cards,
    };
  },
});
