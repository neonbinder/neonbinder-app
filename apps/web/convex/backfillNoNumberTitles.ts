/**
 * NEO-1075 — repair: take "NNO" out of titles saved before a listing title
 * stopped saying it (Jason: "the NNO drop should be global").
 *
 * Only a card with no number (`isNoNumber`: blank or "NNO") is changed, and
 * only one whose stored title says NNO, or whose stored cut facts were made by
 * counting "#NNO" as a piece that did not fit. A card that has a number now and
 * whose title still says NNO is left alone and counted (`skippedNumbered`).
 * It does that job only: a title that says NNO loses those words and keeps every
 * other one. NEO-1099 changed the title rules, so every build here is made with
 * the rules as they read before it (`preNeo1099Inputs`, plus "no NNO"): no
 * NEO-1099 rule reaches a saved title through this pass. Each changing card
 * gets one of:
 *
 *   - `rebuilt`: the stored title is the one the builder wrote just before
 *     NEO-1075 (every id resolves), and rebuilding it only takes the word out:
 *     the title without NNO, and fresh cut facts.
 *   - `rebuiltOlderRule`: the same, for the builder's own title under an
 *     earlier rule (`earlierBuildInputs`).
 *   - `wordRemoved`: any other title that says NNO (typed, an id no longer
 *     resolves, or a rebuild would change other words too): the same title
 *     minus those words. Its cut facts stay as they are, and the stored reason
 *     follows the new text.
 *   - `rebuiltNoWord`: the builder's own title that never said NNO, rebuilt
 *     because its cut facts counted the number. There is no word to take out,
 *     so this is the one kind that may change other words.
 *   - `flagOnly`: the title is already what the rebuild writes; only the cut
 *     facts are written, and nothing is queued.
 *
 * A `rebuiltNoWord` card is left alone when, with the rebuilt title, a copy
 * that lists under its own title would go over eBay's 80 with its Title add-on,
 * or lose its serial number, and with the stored one it would not.
 *
 * A rebuild never brings back a cut flag an operator cleared: when the stored
 * title was cut and the card's flag is off, the new title is written with
 * `NO_TITLE_CUT`.
 *
 * A changed title is queued for eBay for the owners who list the card
 * (`listingTitleRequeue`). Number, description, caption and `lastUpdated` are
 * never touched. A result that would be blank is skipped and counted.
 *
 * ## Reading the dry run
 *
 * `run` with no `confirm` writes nothing. `counts` is what an apply would do to
 * the pages this call read. `rows` holds EVERY changing card that is live on
 * eBay or MySlabs (`live` names which), every `wordRemoved`,
 * `rebuiltOlderRule` and `rebuiltNoWord` card, and a few samples of the rest,
 * each with its title `before` and `after`. A card with copies that list on
 * their own also shows each copy's title before and after (`copies`). "Live" is
 * any link filed under the card, whether or not anyone holds a copy, and a
 * distinct copy's own eBay link (still filed under the old card for a while
 * after Change version): an eBay link that is not ended (a draft may be up), or
 * a MySlabs slab that is posting, live or pending. A call stops after about
 * 150 s, or once `rows` reaches `MAX_ROWS`: resume with `continueCursor` until
 * `isDone`.
 *
 * The rows hold owners' own add-on words and serial numbers: keep the output
 * private.
 *
 * ## Applying
 *
 * Two writers, so a live listing only changes to a title somebody approved:
 *
 *   - `applyApproved` takes `[{cardId, before, after}]` from the dry run, at
 *     most `MAX_APPROVED_ROWS` a call. Each card is planned again and written
 *     only when it still comes to the same `before` and `after`; otherwise it
 *     is listed in `changedSince` and left alone. A call that fails part way
 *     returns what it wrote and says so.
 *   - `run` with `confirm` walks every card and writes only those that are not
 *     live anywhere, counting the live ones in `skippedLive`.
 *
 * Both are idempotent: a repaired card no longer matches.
 *
 * ## Operator commands (see docs/operations/neo1075-backfill-no-number-titles.md)
 *
 *   npx convex run --prod backfillNoNumberTitles:run '{}'
 *   npx convex env set --prod ALLOW_NO_NUMBER_TITLES_BACKFILL 1
 *   npx convex run --prod backfillNoNumberTitles:applyApproved '{"confirm":"BACKFILL","rows":[...]}'
 *   npx convex run --prod backfillNoNumberTitles:run '{"confirm":"BACKFILL"}'
 *   npx convex env remove --prod ALLOW_NO_NUMBER_TITLES_BACKFILL
 *
 * Two independent arms, the project rule for a scripted admin write:
 * `confirm: "BACKFILL"` per invocation, and the env flag per deployment. Each
 * mutation re-checks both itself, so calling it directly cannot write.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  assessListingTitle,
  earlierBuildInputs,
  preNeo1075Inputs,
  preNeo1099Inputs,
  TIDY_UP_STEP_NUMBER,
  TIDY_UP_STEP_TEAM,
  type ListingCardInputs,
  type ListingTitleAssessment,
} from "./features/generateListing";
import {
  generatedTitleTruncatedFlag,
  NO_TITLE_CUT,
  sameTitleCutReason,
  titleCutFields,
  type TitleCutFields,
} from "./features/listingInputs";
import { copyListingTitle, HIDDEN_CHARS } from "./lib/copyListingTitle";
import { isDistinctCopy } from "./lib/distinctCopies";
import { EBAY_COPY_SKU_PREFIX, EBAY_TITLE_MAX, foldEbayTargets } from "./lib/ebayListing";
import { listingCopyOf } from "./lib/listingCopyRow";
import { findSetForSelectorOption } from "./lib/selectorAncestry";
import { listsOnMarketplaces } from "./listingOutbox";
import { queueRetitledCardLater } from "./listingTitleRequeue";
import {
  listingInputsForStoredCard,
  newStoredCardReadCache,
  type StoredCardReadCache,
} from "./storedCardTitle";
import { isNoNumber, saysNoNumber } from "../lib/cards/card-number";
import { copySerialText } from "./lib/stickerCaption";

/** The string an armed call must carry. */
export const CONFIRM_TOKEN = "BACKFILL";

/** The deployment-level arm. Absent, an armed invocation is refused. */
export const ENV_FLAG = "ALLOW_NO_NUMBER_TITLES_BACKFILL";

/** Cards one page READS (the most `numItems` may ask for). */
export const CARDS_PER_PAGE = 50;

/** The action stops starting new pages after this long and hands back a cursor. */
export const RUN_BUDGET_MS = 150_000;

/** Once a call holds this many rows it stops and hands back a cursor; none are dropped. */
export const MAX_ROWS = 500;

/** Rows kept, per call, of cards that are not live and not `wordRemoved`. */
export const MAX_SAMPLES = 10;

/** Most rows one `applyApproved` call takes. */
export const MAX_APPROVED_ROWS = 100;

/** Approved rows one transaction writes. */
export const APPROVED_PER_MUTATION = 25;

/** Copies of one card read; a card with more is skipped and counted. */
export const COPIES_PER_CARD = 100;

/** Link rows read for one card, per platform. A full read counts as live. */
export const LINKS_PER_CARD = 100;

/** eBay link rows read for one copy's own SKUs (one per condition bucket). */
const LINKS_PER_COPY = 10;

function deploymentIsArmed(): boolean {
  const value = process.env[ENV_FLAG];
  return value === "1" || value === "true";
}

const NOT_ARMED_MESSAGE =
  `Refused: this deployment is not armed for the NNO title repair. ` +
  `Set ${ENV_FLAG}=1 on it (npx convex env set ${ENV_FLAG} 1), re-run, and ` +
  `remove the flag afterwards. Nothing was written; the report below is what ` +
  `an armed call would have done.`;
const APPLIED_MESSAGE =
  "Applied to cards that are not live. Live cards were skipped: approve them with applyApproved.";
const APPROVED_MESSAGE = "Applied the approved rows that still match.";
const DRY_RUN_MESSAGE =
  `Dry run, nothing written. Arm with ${ENV_FLAG}=1 on the deployment and ` +
  `call with {"confirm":"${CONFIRM_TOKEN}"} to write.`;
const UNFINISHED_NOTE =
  " Stopped before the end of the table (time budget, row limit, maxPages or an error): resume with the returned continueCursor.";

const platformValidator = v.union(v.literal("ebay"), v.literal("myslabs"));
type Platform = typeof platformValidator.type;

const kindValidator = v.union(
  v.literal("rebuilt"),
  v.literal("rebuiltOlderRule"),
  v.literal("rebuiltNoWord"),
  v.literal("wordRemoved"),
  v.literal("flagOnly"),
);
type Kind = typeof kindValidator.type;

const titlePairValidator = v.object({ before: v.string(), after: v.string() });

const rowValidator = v.object({
  cardId: v.id("cardChecklist"),
  set: v.string(),
  checklist: v.string(),
  kind: kindValidator,
  before: v.string(),
  after: v.string(),
  live: v.array(platformValidator),
  /** The titles of the copies that list on their own. */
  copies: v.optional(v.array(titlePairValidator)),
});
type Row = typeof rowValidator.type;

const countsValidator = v.object({
  scanned: v.number(),
  rebuilt: v.number(),
  rebuiltOlderRule: v.number(),
  rebuiltNoWord: v.number(),
  wordRemoved: v.number(),
  flagOnly: v.number(),
  /** Changing cards that are live on eBay or MySlabs. */
  live: v.number(),
  /** Cards written (an armed call only). */
  written: v.number(),
  /** Written cards whose new title was handed to the eBay queue. */
  queued: v.number(),
  /** Live cards the armed walk left alone. */
  skippedLive: v.number(),
  /** The new title would be blank. */
  skippedBlank: v.number(),
  /** More copies than `COPIES_PER_CARD`: not checked, never written. */
  skippedTooManyCopies: v.number(),
  /** The card has a number now; its title still says NNO. Never written. */
  skippedNumbered: v.number(),
});
type Counts = typeof countsValidator.type;

function emptyCounts(): Counts {
  return {
    scanned: 0,
    rebuilt: 0,
    rebuiltOlderRule: 0,
    rebuiltNoWord: 0,
    wordRemoved: 0,
    flagOnly: 0,
    live: 0,
    written: 0,
    queued: 0,
    skippedLive: 0,
    skippedBlank: 0,
    skippedTooManyCopies: 0,
    skippedNumbered: 0,
  };
}

type Card = Doc<"cardChecklist">;

const EVERY_HIDDEN_CHAR = new RegExp(HIDDEN_CHARS.source, "gu");

/** What one card comes to. */
type Plan = {
  kind: Kind;
  before: string;
  after: string;
  patch: Partial<Card>;
  live: Platform[];
  copies: Array<{ before: string; after: string }>;
};
type Planned = Plan | { skip: "blank" | "tooManyCopies" | "numbered" } | null;

/** What one transaction reads once. */
type PageCache = {
  titles: StoredCardReadCache;
  homes: Map<Id<"collectionContainers">, Doc<"collectionContainers"> | null>;
  sports: Map<Id<"selectorOptions">, string | undefined>;
};

function newPageCache(): PageCache {
  return { titles: newStoredCardReadCache(), homes: new Map(), sports: new Map() };
}

const saysIt = (title: string) => title.split(" ").some(saysNoNumber);

/** `title` minus its "NNO" words, nothing else. */
const withoutNoNumber = (title: string) =>
  title.split(" ").filter((word) => !saysNoNumber(word)).join(" ").trim();

type StoredCutFields = Pick<Card, "listingTitleTruncated" | "listingTitleCutReason">;

function sameCutFields(a: StoredCutFields, b: StoredCutFields): boolean {
  return (
    (a.listingTitleTruncated === true) === (b.listingTitleTruncated === true) &&
    sameTitleCutReason(a.listingTitleCutReason, b.listingTitleCutReason)
  );
}

/** The same cut facts, whatever title each describes. */
function sameCutFacts(a: TitleCutFields, b: TitleCutFields): boolean {
  const untitled = (cut: TitleCutFields): TitleCutFields => ({
    ...cut,
    listingTitleCutReason: cut.listingTitleCutReason && { ...cut.listingTitleCutReason, title: "" },
  });
  return sameCutFields(untitled(a), untitled(b));
}

/** Where the cut list before NEO-1099 numbers a whole team and the card number. */
const TEAM_STEP_BEFORE_NEO1099 = 19;
const NUMBER_STEP_BEFORE_NEO1099 = 20;

/**
 * `titleCutFields` for one of this pass's builds. It reads today's step numbers
 * (`TIDY_UP_STEP_TEAM`, `TIDY_UP_STEP_NUMBER`), so a build before NEO-1099 has
 * its own team and number steps renumbered first.
 */
function cutFieldsOf(inputs: ListingCardInputs, built: ListingTitleAssessment): TitleCutFields {
  if (inputs.preNeo1099 !== true) return titleCutFields(inputs, built, built.title);
  const tidyUpSteps = built.tidyUpSteps.flatMap((step) =>
    step === TEAM_STEP_BEFORE_NEO1099
      ? [TIDY_UP_STEP_TEAM]
      : step === NUMBER_STEP_BEFORE_NEO1099
        ? [TIDY_UP_STEP_NUMBER]
        : [],
  );
  return titleCutFields(inputs, { ...built, tidyUpSteps }, built.title);
}

/** The title to write, before anyone's copies and listings are read. */
type TitlePlan = {
  kind: Kind;
  after: string;
  patch: Partial<Card>;
};

/** The same title minus "NNO". The stored cut facts stay, the reason following the new text. */
function wordRemovedPlan(card: Card): TitlePlan {
  const after = withoutNoNumber(card.listingTitle);
  const patch: Partial<Card> = {};
  if (after !== card.listingTitle) {
    patch.listingTitle = after;
    const reason = card.listingTitleCutReason;
    if (reason && reason.title === card.listingTitle) {
      patch.listingTitleCutReason = { ...reason, title: after };
    }
  }
  return { kind: "wordRemoved", after, patch };
}

/** What a no-number card's title calls for, or null when NNO has nothing to do with it. */
async function planTitle(
  ctx: MutationCtx,
  card: Card,
  cache: PageCache,
): Promise<TitlePlan | null> {
  const says = saysIt(card.listingTitle);
  // Only a stored cut fact can be stale on a title that does not say NNO.
  if (!says && card.listingTitleTruncated !== true && card.listingTitleCutReason === undefined) return null;

  const { inputs: today, unresolved } = await listingInputsForStoredCard(ctx, card, cache.titles);
  // The rules saved titles were written by, plus "no NNO": no NEO-1099 rule.
  // Except for a title only today's rules write (written since NEO-1099), which
  // is judged as today's.
  const writes = (build: ListingCardInputs) => assessListingTitle(build).title === card.listingTitle;
  const production = preNeo1099Inputs(today);
  const sinceNeo1099 = writes(today) && !writes(production) && !writes(preNeo1075Inputs(production));
  const inputs = sinceNeo1099 ? today : production;
  const built = assessListingTitle(inputs);
  const cut = cutFieldsOf(inputs, built);
  if (!says) {
    if (sameCutFields(card, cut)) return null;
    // Stale because of NNO: the build that counted "#NNO" cuts differently.
    const old = preNeo1075Inputs(inputs);
    if (sameCutFacts(cutFieldsOf(old, assessListingTitle(old)), cut)) return null;
  }
  const resolved =
    unresolved.players === 0 && unresolved.teams === 0 && unresolved.cameos === 0 && !unresolved.parent;
  // The builds, this one or earlier, that write the stored title: any makes it the builder's own.
  const matching = resolved
    ? [inputs, ...earlierBuildInputs(inputs)]
        .map((build) => assessListingTitle(build))
        .filter((assessment) => assessment.title === card.listingTitle)
    : [];
  if (matching.length === 0) return says ? wordRemovedPlan(card) : null;
  // The stored title was cut and its flag is off: the operator cleared it (`titleReviewed`).
  const cleared =
    card.listingTitleTruncated !== true &&
    matching.some((assessment) => generatedTitleTruncatedFlag(assessment) === true);
  if (built.title === card.listingTitle) {
    return cleared ? null : { kind: "flagOnly", after: built.title, patch: { ...cut } };
  }
  // A rebuild that changes more than the word is not this pass's job.
  if (says && built.title !== withoutNoNumber(card.listingTitle)) return wordRemovedPlan(card);
  const kind: Kind = !says
    ? "rebuiltNoWord"
    : card.listingTitle === assessListingTitle(preNeo1075Inputs(inputs)).title
      ? "rebuilt"
      : "rebuiltOlderRule";
  return { kind, after: built.title, patch: { listingTitle: built.title, ...(cleared ? NO_TITLE_CUT : cut) } };
}

async function homeOf(ctx: MutationCtx, id: Id<"collectionContainers">, cache: PageCache) {
  let home = cache.homes.get(id);
  if (home === undefined) {
    home = await ctx.db.get(id);
    cache.homes.set(id, home);
  }
  return home;
}

/** A draft may be up all the same (a run that died before it recorded the publish). */
const upOnEbay = (links: ReadonlyArray<Doc<"marketplaceListingLinks">>, bound: number) =>
  links.length === bound || links.some((l) => l.status !== "ended");

/**
 * Which platforms have a listing up that would take the card's title: any link
 * filed under the card, and a distinct copy's own eBay link wherever it is
 * filed (Change version leaves it under the old card until the next drain).
 */
async function livePlatforms(
  ctx: MutationCtx,
  card: Card,
  rows: ReadonlyArray<Doc<"collectionCopies">>,
): Promise<Platform[]> {
  const filed = await ctx.db
    .query("marketplaceListingLinks")
    .withIndex("by_card", (q) => q.eq("cardId", card._id))
    .take(LINKS_PER_CARD);
  let ebay = upOnEbay(filed, LINKS_PER_CARD);
  for (const row of rows) {
    if (ebay) break;
    const graded = row.grading !== undefined;
    if (!isDistinctCopy({ graded, serialNumber: row.serialNumber, printRun: card.printRun })) continue;
    const prefix = `${EBAY_COPY_SKU_PREFIX}-${row._id}-`;
    const own = await ctx.db
      .query("marketplaceListingLinks")
      .withIndex("by_owner_platform_sku", (q) =>
        q.eq("ownerId", row.ownerId).eq("platform", "ebay").gte("sku", prefix).lt("sku", `${prefix}~`),
      )
      .take(LINKS_PER_COPY);
    ebay = upOnEbay(own, LINKS_PER_COPY);
  }
  const slabs = await ctx.db
    .query("myslabsListingLinks")
    .withIndex("by_card", (q) => q.eq("cardId", card._id))
    .take(LINKS_PER_CARD);
  const myslabs =
    slabs.length === LINKS_PER_CARD ||
    slabs.some((l) => l.status === "posting" || l.status === "live" || l.status === "pending");
  return [...(ebay ? (["ebay"] as const) : []), ...(myslabs ? (["myslabs"] as const) : [])];
}

/** A copy that lists on its own, with what its title is composed from. */
type OwnTitleCopy = {
  serialNumber?: string;
  listingLabel?: string;
  hasOtherListing: boolean;
};

/**
 * The copies of the card that list under their own title (`distinctCopies`, in
 * a listed box), read the way the eBay drain folds them.
 */
async function ownTitleCopies(
  ctx: MutationCtx,
  card: Card,
  rows: ReadonlyArray<Doc<"collectionCopies">>,
  cache: PageCache,
): Promise<OwnTitleCopy[]> {
  const byOwner = new Map<string, Array<ReturnType<typeof listingCopyOf>>>();
  for (const row of rows) {
    const home = await homeOf(ctx, row.homeId, cache);
    const listed = home !== null && home.ownerId === row.ownerId && listsOnMarketplaces(home);
    const copies = byOwner.get(row.ownerId) ?? [];
    copies.push(listingCopyOf(row, card._id, listed, card.printRun));
    byOwner.set(row.ownerId, copies);
  }
  const out: OwnTitleCopy[] = [];
  for (const copies of byOwner.values()) {
    // Only which copies get a listing is read, as `cardListedOn` reads it: no price, no SKU.
    const { targets } = foldEbayTargets({ copies, commonPriceCents: null });
    for (const copy of copies) {
      if (!copy.distinct || !copy.homeIsBox || copy.quantity < 1) continue;
      out.push({
        ...(copy.serialNumber !== undefined ? { serialNumber: copy.serialNumber } : {}),
        ...(copy.listingLabel !== undefined ? { listingLabel: copy.listingLabel } : {}),
        hasOtherListing: targets.some((t) => t.copy?.copyId !== copy.copyId),
      });
    }
  }
  return out;
}

async function planCard(ctx: MutationCtx, card: Card, cache: PageCache): Promise<Planned> {
  if (!isNoNumber(card.cardNumber)) return saysIt(card.listingTitle) ? { skip: "numbered" } : null;
  const title = await planTitle(ctx, card, cache);
  if (title === null) return null;

  const rows = await ctx.db
    .query("collectionCopies")
    .withIndex("by_card", (q) => q.eq("cardId", card._id))
    .take(COPIES_PER_CARD + 1);
  if (rows.length > COPIES_PER_CARD) return { skip: "tooManyCopies" };

  const copies = await ownTitleCopies(ctx, card, rows, cache);
  if (!cache.sports.has(card.sportId)) {
    cache.sports.set(card.sportId, (await ctx.db.get(card.sportId))?.value);
  }
  const sport = cache.sports.get(card.sportId);
  const copyTitle = (stored: string, copy: OwnTitleCopy) =>
    copyListingTitle({
      title: stored,
      ...(typeof card.printRun === "number" ? { printRun: card.printRun } : {}),
      ...(sport ? { sport } : {}),
      copy,
      hasOtherListing: copy.hasOtherListing,
      max: EBAY_TITLE_MAX,
    });

  /** The serial number `stored` says in the copy's own title, when it says one. */
  const serialIn = (stored: string, copy: OwnTitleCopy): boolean => {
    if (!copy.hasOtherListing) return false;
    const serial = copySerialText(copy.serialNumber?.replace(EVERY_HIDDEN_CHAR, ""), card.printRun);
    return serial !== undefined && copyTitle(stored, copy).split(" ").includes(serial);
  };

  // Only a title with no word to take out is rebuilt into other words.
  if (title.kind === "rebuiltNoWord") {
    const worseForACopy = copies.some(
      (copy) =>
        (Boolean(copy.listingLabel?.trim()) &&
          copyTitle(title.after, copy).length > EBAY_TITLE_MAX &&
          copyTitle(card.listingTitle, copy).length <= EBAY_TITLE_MAX) ||
        (serialIn(card.listingTitle, copy) && !serialIn(title.after, copy)),
    );
    if (worseForACopy) return null;
  }

  if (title.after.trim() === "") return { skip: "blank" };
  const next = { ...card, ...title.patch } as Card;
  if (next.listingTitle === card.listingTitle && sameCutFields(card, next)) return null;

  return {
    kind: title.kind,
    before: card.listingTitle,
    after: title.after,
    patch: title.patch,
    live: await livePlatforms(ctx, card, rows),
    copies: copies.map((copy) => ({
      before: copyTitle(card.listingTitle, copy),
      after: copyTitle(title.after, copy),
    })),
  };
}

/** Write one planned card and queue its retitle. */
async function writeCard(
  ctx: MutationCtx,
  cardId: Id<"cardChecklist">,
  plan: Plan,
  counts: Counts,
): Promise<void> {
  await ctx.db.patch(cardId, plan.patch);
  counts.written += 1;
  if (plan.after === plan.before) return;
  await queueRetitledCardLater(ctx, cardId);
  counts.queued += 1;
}

function countPlan(counts: Counts, plan: Plan): void {
  counts[plan.kind] += 1;
  if (plan.live.length > 0) counts.live += 1;
}

async function reportRow(ctx: MutationCtx, card: Card, plan: Plan): Promise<Row> {
  const leaf = await ctx.db.get(card.selectorOptionId);
  const setId = await findSetForSelectorOption(ctx, card.selectorOptionId);
  const set = setId ? await ctx.db.get(setId) : null;
  return {
    cardId: card._id,
    set: set?.value ?? "(no set above it)",
    checklist: leaf?.value ?? "(gone)",
    kind: plan.kind,
    before: plan.before,
    after: plan.after,
    live: plan.live,
    ...(plan.copies.length > 0 ? { copies: plan.copies } : {}),
  };
}

/** A row that is only a sample: not live, and no kind the report lists in full. */
const isSample = (row: Pick<Row, "live" | "kind">) =>
  row.live.length === 0 && (row.kind === "rebuilt" || row.kind === "flagOnly");

/** What one page reports. */
type PageReport = {
  armed: boolean;
  counts: Counts;
  rows: Row[];
  isDone: boolean;
  continueCursor: string;
};

/**
 * One page of cards in `by_selector_option_and_sort` order. Writes only when
 * BOTH arms are present, and only cards that are not live; otherwise reports.
 */
export const backfillNoNumberTitlesPage = internalMutation({
  args: {
    cursor: v.union(v.string(), v.null()),
    confirm: v.optional(v.string()),
    /** Cards to read, 1..`CARDS_PER_PAGE` (default the max). */
    numItems: v.optional(v.number()),
  },
  returns: v.object({
    armed: v.boolean(),
    counts: countsValidator,
    rows: v.array(rowValidator),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const armed = args.confirm === CONFIRM_TOKEN && deploymentIsArmed();
    const requested = Number.isFinite(args.numItems) ? Math.floor(args.numItems as number) : CARDS_PER_PAGE;
    const page = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option_and_sort")
      .paginate({ numItems: Math.max(1, Math.min(CARDS_PER_PAGE, requested)), cursor: args.cursor });

    const cache = newPageCache();
    const counts = emptyCounts();
    const rows: Row[] = [];
    let samples = 0;
    for (const card of page.page) {
      counts.scanned += 1;
      const plan = await planCard(ctx, card, cache);
      if (plan === null) continue;
      if ("skip" in plan) {
        if (plan.skip === "blank") counts.skippedBlank += 1;
        else if (plan.skip === "numbered") counts.skippedNumbered += 1;
        else counts.skippedTooManyCopies += 1;
        continue;
      }
      countPlan(counts, plan);
      const sample = isSample(plan);
      if (!sample || samples < MAX_SAMPLES) {
        if (sample) samples += 1;
        rows.push(await reportRow(ctx, card, plan));
      }
      if (!armed) continue;
      if (plan.live.length > 0) counts.skippedLive += 1;
      else await writeCard(ctx, card._id, plan, counts);
    }
    return { armed, counts, rows, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});

export const run = internalAction({
  args: {
    /** `"BACKFILL"` states the intent to write; anything else is a dry run. */
    confirm: v.optional(v.string()),
    /** A previous call's `continueCursor`; absent starts at the first card. */
    cursor: v.optional(v.string()),
    /** Cards per page, 1..`CARDS_PER_PAGE`. */
    numItems: v.optional(v.number()),
    /** Stop after this many pages (and hand back the cursor). */
    maxPages: v.optional(v.number()),
  },
  returns: v.object({
    armed: v.boolean(),
    message: v.string(),
    pages: v.number(),
    isDone: v.boolean(),
    continueCursor: v.optional(v.string()),
    counts: countsValidator,
    /** Every live, `wordRemoved`, `rebuiltOlderRule` and `rebuiltNoWord` card, and up to `MAX_SAMPLES` others. */
    rows: v.array(rowValidator),
  }),
  handler: async (ctx, args) => {
    const intendsToWrite = args.confirm === CONFIRM_TOKEN;
    const refusedForFlag = intendsToWrite && !deploymentIsArmed();
    const startedAt = Date.now();
    const totals = emptyCounts();
    const rows: Row[] = [];
    let samples = 0;
    let cursor: string | null = args.cursor ?? null;
    let pages = 0;
    let isDone = false;
    let armed = false;
    let failure: string | null = null;
    const maxPages =
      args.maxPages !== undefined && Number.isFinite(args.maxPages)
        ? Math.max(1, Math.floor(args.maxPages))
        : Number.POSITIVE_INFINITY;
    for (;;) {
      let page: PageReport;
      try {
        page = await ctx.runMutation(internal.backfillNoNumberTitles.backfillNoNumberTitlesPage, {
          cursor,
          // A refused call never hands the token on: the page is a dry run.
          ...(intendsToWrite && !refusedForFlag ? { confirm: CONFIRM_TOKEN } : {}),
          ...(args.numItems !== undefined ? { numItems: args.numItems } : {}),
        });
      } catch (error) {
        // The pages before this one are already saved: report them and the cursor to resume from.
        if (pages === 0) throw error;
        failure = error instanceof Error ? error.message : String(error);
        break;
      }
      pages += 1;
      armed = armed || page.armed;
      for (const key of Object.keys(totals) as Array<keyof Counts>) totals[key] += page.counts[key];
      for (const row of page.rows) {
        if (isSample(row)) {
          if (samples >= MAX_SAMPLES) continue;
          samples += 1;
        }
        rows.push(row);
      }
      cursor = page.continueCursor;
      if (page.isDone) {
        isDone = true;
        break;
      }
      if (pages >= maxPages || rows.length >= MAX_ROWS || Date.now() - startedAt >= RUN_BUDGET_MS) break;
    }

    // ONE audit line: counts and flags only, never card or set text.
    console.log(
      JSON.stringify({
        msg: "backfill_no_number_titles",
        armed,
        refusedForFlag,
        resumed: args.cursor !== undefined,
        pages,
        isDone,
        failed: failure !== null,
        ...totals,
      }),
    );

    const base = refusedForFlag ? NOT_ARMED_MESSAGE : armed ? APPLIED_MESSAGE : DRY_RUN_MESSAGE;
    return {
      armed,
      message: failure !== null ? `Stopped on an error: ${failure}.${UNFINISHED_NOTE}` : isDone ? base : base + UNFINISHED_NOTE,
      pages,
      isDone,
      ...(!isDone && cursor !== null ? { continueCursor: cursor } : {}),
      counts: totals,
      rows,
    };
  },
});

const approvedRowValidator = v.object({
  cardId: v.id("cardChecklist"),
  before: v.string(),
  after: v.string(),
});

/** An approved row left alone: the card's title now, and what it would get now (null: nothing). */
const changedSinceValidator = v.object({
  cardId: v.id("cardChecklist"),
  title: v.union(v.string(), v.null()),
  after: v.union(v.string(), v.null()),
});
type ChangedSince = typeof changedSinceValidator.type;

const approvedReportValidator = v.object({
  armed: v.boolean(),
  /** Rows that still match, written when armed. */
  matched: v.number(),
  written: v.number(),
  queued: v.number(),
  /** Rows whose card already reads `after` and needs nothing more. */
  alreadyDone: v.number(),
  changedSince: v.array(changedSinceValidator),
});

/** One transaction's share of an approved list. Writes only when both arms are present. */
export const applyApprovedRows = internalMutation({
  args: { confirm: v.optional(v.string()), rows: v.array(approvedRowValidator) },
  returns: approvedReportValidator,
  handler: async (ctx, args) => {
    if (args.rows.length > APPROVED_PER_MUTATION) {
      throw new Error(`At most ${APPROVED_PER_MUTATION} rows a transaction`);
    }
    const armed = args.confirm === CONFIRM_TOKEN && deploymentIsArmed();
    const cache = newPageCache();
    const counts = emptyCounts();
    let matched = 0;
    let alreadyDone = 0;
    const changedSince: ChangedSince[] = [];
    for (const row of args.rows) {
      const card = await ctx.db.get(row.cardId);
      const plan = card ? await planCard(ctx, card, cache) : null;
      if (card && plan === null && card.listingTitle === row.after) {
        alreadyDone += 1;
        continue;
      }
      if (!card || plan === null || "skip" in plan || plan.before !== row.before || plan.after !== row.after) {
        changedSince.push({
          cardId: row.cardId,
          title: card?.listingTitle ?? null,
          after: plan !== null && !("skip" in plan) ? plan.after : null,
        });
        continue;
      }
      matched += 1;
      if (armed) await writeCard(ctx, card._id, plan, counts);
    }
    return { armed, matched, written: counts.written, queued: counts.queued, alreadyDone, changedSince };
  },
});

export const applyApproved = internalAction({
  args: {
    /** `"BACKFILL"` states the intent to write; anything else only checks the rows. */
    confirm: v.optional(v.string()),
    /** `{cardId, before, after}` as the dry run reported them. */
    rows: v.array(approvedRowValidator),
  },
  returns: v.object({
    ...approvedReportValidator.fields,
    message: v.string(),
    received: v.number(),
  }),
  handler: async (ctx, args) => {
    if (args.rows.length > MAX_APPROVED_ROWS) {
      throw new Error(`Refused: at most ${MAX_APPROVED_ROWS} rows a call, got ${args.rows.length}. Nothing was written.`);
    }
    const intendsToWrite = args.confirm === CONFIRM_TOKEN;
    const refusedForFlag = intendsToWrite && !deploymentIsArmed();
    const total = {
      armed: false,
      matched: 0,
      written: 0,
      queued: 0,
      alreadyDone: 0,
      changedSince: [] as ChangedSince[],
    };
    let processed = 0;
    let failure: string | null = null;
    for (let i = 0; i < args.rows.length; i += APPROVED_PER_MUTATION) {
      const rows = args.rows.slice(i, i + APPROVED_PER_MUTATION);
      let part: typeof total;
      try {
        part = await ctx.runMutation(internal.backfillNoNumberTitles.applyApprovedRows, {
          ...(intendsToWrite && !refusedForFlag ? { confirm: CONFIRM_TOKEN } : {}),
          rows,
        });
      } catch (error) {
        // The rows before this part are already saved: report them.
        if (processed === 0) throw error;
        failure = error instanceof Error ? error.message : String(error);
        break;
      }
      processed += rows.length;
      total.armed = total.armed || part.armed;
      total.matched += part.matched;
      total.written += part.written;
      total.queued += part.queued;
      total.alreadyDone += part.alreadyDone;
      total.changedSince.push(...part.changedSince);
    }
    console.log(
      JSON.stringify({
        msg: "backfill_no_number_titles_approved",
        armed: total.armed,
        refusedForFlag,
        received: args.rows.length,
        processed,
        failed: failure !== null,
        matched: total.matched,
        written: total.written,
        queued: total.queued,
        alreadyDone: total.alreadyDone,
        changedSince: total.changedSince.length,
      }),
    );
    const base = refusedForFlag ? NOT_ARMED_MESSAGE : total.armed ? APPROVED_MESSAGE : DRY_RUN_MESSAGE;
    return {
      ...total,
      received: args.rows.length,
      message:
        failure !== null
          ? `Stopped on an error after the first ${processed} of ${args.rows.length} rows: ${failure}. ` +
            `The totals count those rows only. Send the same rows again, fewer than 25 at a time.`
          : base,
    };
  },
});
