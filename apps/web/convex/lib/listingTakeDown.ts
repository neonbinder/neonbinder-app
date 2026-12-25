/**
 * NEO-973 — whether a change takes a live listing down. Jason: "If something
 * changes about a listing that makes the card no longer listable on a
 * marketplace we should warn the user that it will get taken down and if they
 * say yes then we take the listing down."
 *
 * Pure and env-free: every answer about what lists comes from the drains' own
 * folds (`foldEbayTargets`, `foldMyslabsTargets`, `foldBscTargets`), over the
 * lines the caller read. Nothing here restates a listing rule; which line
 * belongs to which listing is the fold run over that line alone.
 * `listingTakeDown.ts` does the reads and refuses the write.
 *
 * Only NB's own reasons count (`TakeDownReason`): a marketplace's refusal or a
 * passing trouble is not something this change causes.
 */
import type { Id } from "../_generated/dataModel";
import { PLATFORM_NAME, type ListingPlatformKey } from "../../lib/marketplace/listing-copy";
import type { BscEra } from "./bscConditions";
import { foldBscTargets, type ListingCopy, type ListingProblemReason } from "./bscSheetPlan";
import { foldEbayTargets } from "./ebayListing";
import {
  centsToMyslabsValue,
  foldMyslabsTargets,
  type MyslabsGrader,
  type MyslabsListingCopy,
} from "./myslabsListing";

/** The `ConvexError` code a write that would take a listing down is refused with. */
export const LISTING_COMES_DOWN = "LISTING_COMES_DOWN";

/** Why a card could no longer list. All NB's own facts. */
export type TakeDownReason =
  | "noPhoto"
  | "noPrice"
  /** MySlabs only: under the collector's minimum price. */
  | "belowMinimum"
  /** A graded copy the platform cannot list (eBay, BSC: any slab; MySlabs: a grade it cannot take). */
  | "graded"
  | "noCondition"
  | "titleTooLong"
  /** eBay only. */
  | "noLeague"
  /** BSC only: the card carries no BuySportsCards id. */
  | "noLink"
  /** MySlabs and BSC: the card's set gives no year the platform can use. */
  | "noYear";

/** One entry of the refusal's `reasons`. */
export type TakeDownEntry = {
  platform: ListingPlatformKey;
  reason: TakeDownReason;
  /** Live listings that come down for this reason. */
  count: number;
  /** `belowMinimum` only: the minimum, whole cents. */
  minimumCents?: number;
  /** `setMinimum` only: there may be more than `count`. */
  capped?: boolean;
};

/** The `ConvexError` data a client gets. */
export type ListingComesDownData = {
  code: typeof LISTING_COMES_DOWN;
  /** The platforms still to confirm, in NB's order. Retry with these added to `takeDown`. */
  platforms: ListingPlatformKey[];
  reasons: TakeDownEntry[];
  /** Reads well alone in a toast. */
  message: string;
};

/** One platform's answer for one card: which listing each for-sale line is in, and why each cannot list. */
export interface ListingView {
  /** Line id → listing key. Lines that are not for sale are absent. A key starting `!` lists nowhere. */
  keyOf: Map<string, string>;
  /** Listing key → why it cannot list; empty when it can. */
  reasons: Map<string, Set<TakeDownReason>>;
  /** MySlabs: a graded key's grader and grade (they end its title). */
  gradings: Map<string, { grader: string; grade: string }>;
}

/** A key that stands for stock no listing takes (a slab on eBay, a line with no condition). */
export function isUnlistedKey(key: string): boolean {
  return key.startsWith("!");
}

function emptyView(): ListingView {
  return { keyOf: new Map(), reasons: new Map(), gradings: new Map() };
}

function put(view: ListingView, copyId: string, key: string, reasons?: TakeDownReason[]): void {
  view.keyOf.set(copyId, key);
  if (reasons) view.reasons.set(key, new Set(reasons));
  else if (!view.reasons.has(key)) view.reasons.set(key, new Set());
}

export function ebayView(
  lines: readonly MyslabsListingCopy[],
  commonPriceCents: number | null,
): ListingView {
  const view = emptyView();
  const skuFor = () => ""; // never sent
  for (const t of foldEbayTargets({ copies: lines, commonPriceCents, skuFor }).targets) {
    const reasons = new Set<TakeDownReason>();
    if (t.priceCents === null) reasons.add("noPrice");
    if (t.photoCopyId === null) reasons.add("noPhoto");
    view.reasons.set(t.conditionCode, reasons);
  }
  for (const line of lines) {
    const one = foldEbayTargets({ copies: [line], commonPriceCents, skuFor });
    const target = one.targets[0];
    const hold = one.holds[0];
    if (target) put(view, line.copyId, target.conditionCode);
    else if (hold) {
      const reason: TakeDownReason = hold.reason === "graded" ? "graded" : "noCondition";
      put(view, line.copyId, `!${reason}`, [reason]);
    }
  }
  return view;
}

export function myslabsView(
  lines: readonly MyslabsListingCopy[],
  minimumCents: number,
  skuOwnerPart: string,
): ListingView {
  const view = emptyView();
  for (const t of foldMyslabsTargets({ skuOwnerPart, copies: lines, minimumCents }).targets) {
    const reasons = new Set<TakeDownReason>();
    if (t.priceCents === null) reasons.add("noPrice");
    else if (t.priceCents < minimumCents) reasons.add("belowMinimum");
    if (t.photoCopyId === null) reasons.add("noPhoto");
    view.reasons.set(t.listingKey, reasons);
    if (t.target.kind === "graded") {
      view.gradings.set(t.listingKey, { grader: t.target.grader as MyslabsGrader, grade: t.target.grade });
    }
  }
  for (const line of lines) {
    const one = foldMyslabsTargets({ skuOwnerPart, copies: [line], minimumCents });
    const target = one.targets[0];
    if (target) put(view, line.copyId, target.listingKey);
    else if (one.holds[0]) {
      // A slab whose grade or cert MySlabs cannot take, or a raw line with no condition.
      const reason: TakeDownReason = line.graded ? "graded" : "noCondition";
      put(view, line.copyId, `!${reason}`, [reason]);
    }
  }
  return view;
}

const BSC_HOLD: Partial<Record<ListingProblemReason, TakeDownReason>> = {
  graded: "graded",
  no_condition: "noCondition",
  no_era: "noYear",
};

export function bscView(
  lines: readonly MyslabsListingCopy[],
  era: BscEra | null,
  commonPriceCents: number | null,
): ListingView {
  const view = emptyView();
  const copies: ListingCopy[] = lines.map((l) => ({
    ...l,
    card: { kind: "catalog", id: l.cardId as Id<"cardChecklist"> },
  }));
  const skuFor = () => ""; // never sent
  for (const t of foldBscTargets({ copies, era, commonPriceCents, skuFor }).targets) {
    view.reasons.set(t.bscCondition, new Set(t.priceCents === null ? ["noPrice"] : []));
  }
  for (const copy of copies) {
    const one = foldBscTargets({ copies: [copy], era, commonPriceCents, skuFor });
    const target = one.targets[0];
    if (target) put(view, copy.copyId, target.bscCondition);
    else {
      const reason = one.problems[0] ? BSC_HOLD[one.problems[0].reason] : undefined;
      if (reason) put(view, copy.copyId, `!${reason}`, [reason]);
    }
  }
  return view;
}

/**
 * The reasons a live listing comes down for. `was` is why it already could not
 * list; `options` are the places its stock can be now. None when any option
 * adds nothing new (it still lists, or it was already stuck that way).
 */
export function reasonsThatTakeItDown(
  was: ReadonlySet<TakeDownReason>,
  options: ReadonlyArray<ReadonlySet<TakeDownReason>>,
): TakeDownReason[] {
  const all = new Set<TakeDownReason>();
  for (const now of options) {
    const added = [...now].filter((reason) => !was.has(reason));
    if (added.length === 0) return [];
    for (const reason of added) all.add(reason);
  }
  return [...all];
}

/** The lines of `view` that are in the listing `key`. */
export function membersOf(view: ListingView, key: string): string[] {
  return [...view.keyOf].filter(([, k]) => k === key).map(([copyId]) => copyId);
}

/** Whether any line is for sale under `key`. */
export function hasStock(view: ListingView, key: string): boolean {
  for (const k of view.keyOf.values()) if (k === key) return true;
  return false;
}

// ── Words ──────────────────────────────────────────────────────────────────

function joined(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function dollars(cents: number): string {
  return `$${centsToMyslabsValue(cents)}`;
}

function sentence(reason: TakeDownReason, platforms: string, minimumCents: number | undefined): string {
  switch (reason) {
    case "noPhoto":
      return `${platforms} listings need a photo, and this is the last one.`;
    case "noPrice":
      return `${platforms} listings need a price, and this leaves none.`;
    case "belowMinimum":
      return `That price is under your ${platforms} minimum of ${dollars(minimumCents ?? 0)}.`;
    case "graded":
      return `NeonBinder can't list this graded card on ${platforms}.`;
    case "noCondition":
      return `${platforms} listings need a condition, and this card would have none.`;
    case "titleTooLong":
      return `This card's title is too long for ${platforms}.`;
    case "noLeague":
      return `${platforms} needs a league, and this card doesn't have one yet.`;
    case "noLink":
      return `This card isn't linked to ${platforms} yet.`;
    case "noYear":
      return `${platforms} needs a year, and this card has none it can use.`;
  }
}

/**
 * The refusal in plain words: one sentence per reason, naming the
 * marketplaces, then when it happens.
 */
export function takeDownMessage(entries: readonly TakeDownEntry[], listings: number): string {
  const byReason = new Map<TakeDownReason, { names: string[]; minimumCents?: number }>();
  for (const e of entries) {
    const group = byReason.get(e.reason) ?? { names: [], minimumCents: e.minimumCents };
    group.names.push(PLATFORM_NAME[e.platform]);
    byReason.set(e.reason, group);
  }
  const said = [...byReason].map(([reason, g]) => sentence(reason, joined(g.names), g.minimumCents));
  said.push(listings === 1 ? "The listing comes down on the next sync." : "The listings come down on the next sync.");
  return said.join(" ");
}

/** `setMinimum`'s refusal: how many live MySlabs listings the new minimum takes down. */
export function minimumTakeDownMessage(count: number, minimumCents: number, capped: boolean): string {
  const what = `${capped ? "At least " : ""}${count} ${PLATFORM_NAME.myslabs} ${count === 1 ? "listing is" : "listings are"} priced under ${dollars(minimumCents)}.`;
  return `${what} ${count === 1 ? "It comes" : "They come"} down on the next sync.`;
}
