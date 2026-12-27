/**
 * NEO-973 — whether a change takes a live listing down. Jason: "If something
 * changes about a listing that makes the card no longer listable on a
 * marketplace we should warn the user that it will get taken down and if they
 * say yes then we take the listing down."
 *
 * Pure and env-free: every answer about what lists comes from the drains' own
 * folds (`foldEbayTargets`, `foldMyslabsTargets`, `foldBscTargets`), over the
 * lines the caller read, and on eBay and MySlabs from the drains' own hand-out
 * of a card's listings (`assignEbaySkus`, `assignMyslabsKeys`, NEO-979): a
 * listing is keyed as the drain would key it, one per distinct copy. Nothing
 * here restates a listing rule; which line belongs to which listing is the fold
 * run over that line alone. `listingTakeDown.ts` does the reads and refuses the
 * write.
 *
 * Only NB's own reasons count (`TakeDownReason`): a marketplace's refusal or a
 * passing trouble is not something this change causes.
 */
import type { Id } from "../_generated/dataModel";
import { PLATFORM_NAME, type ListingPlatformKey } from "../../lib/marketplace/listing-copy";
import type { BscEra } from "./bscConditions";
import { foldBscTargets, type ListingCopy, type ListingProblemReason } from "./bscSheetPlan";
import type { CopyTitleFacts } from "./copyListingTitle";
import { assignEbaySkus, foldEbayTargets, UNCHECKED_EBAY_SKUS as skus, type EbaySkuLink } from "./ebayListing";
import {
  assignMyslabsKeys,
  centsToMyslabsValue,
  foldMyslabsTargets,
  type MyslabsGrader,
  type MyslabsKeyLink,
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
  /** BSC only: the card carries no BuySportsCards id, or shares it with another card of its variant. */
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
  /** `setMinimum` only: there may be more than `count`, which can then be 0. */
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
  /** NEO-979: the keys that are one distinct copy's own listing, and what its title adds. */
  copies: Map<string, CopyTitleFacts>;
}

/** A key that stands for stock no listing takes (a slab on eBay, a line with no condition). */
export function isUnlistedKey(key: string): boolean {
  return key.startsWith("!");
}

function emptyView(): ListingView {
  return { keyOf: new Map(), reasons: new Map(), gradings: new Map(), copies: new Map() };
}

function put(view: ListingView, copyId: string, key: string, reasons?: TakeDownReason[]): void {
  view.keyOf.set(copyId, key);
  if (reasons) view.reasons.set(key, new Set(reasons));
  else if (!view.reasons.has(key)) view.reasons.set(key, new Set());
}

/**
 * NEO-979: what `assignEbaySkus` reads of the card's link rows. Absent: the
 * fold's own SKUs, before any listing is handed on.
 */
export interface EbayHandOut {
  linkOf: (sku: string) => EbaySkuLink | null;
  photoKeysOf: (copyId: string) => readonly string[];
}

/** Keyed by SKU, the drain's own. */
export function ebayView(
  lines: readonly MyslabsListingCopy[],
  commonPriceCents: number | null,
  handOut?: EbayHandOut,
): ListingView {
  const view = emptyView();
  const { targets } = foldEbayTargets({ copies: lines, commonPriceCents, skus });
  const defaults = targets.map((t) => t.sku);
  if (handOut) assignEbaySkus({ targets, copies: lines, skus, ...handOut });
  const keyOf = new Map(targets.map((t, i) => [defaults[i], t.sku]));
  for (const t of targets) {
    const reasons = new Set<TakeDownReason>();
    if (t.priceCents === null) reasons.add("noPrice");
    if (t.photoCopyId === null) reasons.add("noPhoto");
    view.reasons.set(t.sku, reasons);
    if (t.copy) view.copies.set(t.sku, t.copy);
  }
  for (const line of lines) {
    const one = foldEbayTargets({ copies: [line], commonPriceCents, skus });
    const target = one.targets[0];
    const hold = one.holds[0];
    if (target) put(view, line.copyId, keyOf.get(target.sku) ?? target.sku);
    else if (hold) {
      const reason: TakeDownReason = hold.reason === "graded" ? "graded" : "noCondition";
      put(view, line.copyId, `!${reason}`, [reason]);
    }
  }
  return view;
}

/** Keyed by listing key, as the drain would hand them out (`linkOf`: the card's link rows by SKU). */
export function myslabsView(
  lines: readonly MyslabsListingCopy[],
  minimumCents: number,
  skuOwnerPart: string,
  linkOf?: (sku: string) => MyslabsKeyLink | null,
): ListingView {
  const view = emptyView();
  const { targets } = foldMyslabsTargets({ skuOwnerPart, copies: lines, minimumCents });
  const defaults = targets.map((t) => t.sku);
  if (linkOf) assignMyslabsKeys({ skuOwnerPart, targets, linkOf, copies: lines });
  const keyOf = new Map(targets.map((t, i) => [defaults[i], t.listingKey]));
  for (const t of targets) {
    const reasons = new Set<TakeDownReason>();
    if (t.priceCents === null) reasons.add("noPrice");
    else if (t.priceCents < minimumCents) reasons.add("belowMinimum");
    if (t.photoCopyId === null) reasons.add("noPhoto");
    view.reasons.set(t.listingKey, reasons);
    if (t.copy) view.copies.set(t.listingKey, t.copy);
    if (t.target.kind === "graded") {
      view.gradings.set(t.listingKey, { grader: t.target.grader as MyslabsGrader, grade: t.target.grade });
    }
  }
  for (const line of lines) {
    const one = foldMyslabsTargets({ skuOwnerPart, copies: [line], minimumCents });
    const target = one.targets[0];
    if (target) put(view, line.copyId, keyOf.get(target.sku) ?? target.listingKey);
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

/** A reason said for one group of marketplaces; MySlabs words two of its own. */
interface ReasonSaid {
  reason: TakeDownReason;
  platforms: ListingPlatformKey[];
  count: number;
  minimumCents?: number;
}

/**
 * MySlabs means something else by these: its price is the card's own only, and
 * it takes slabs, just not every grade or cert.
 */
const MYSLABS_OWN_WORDS: ReadonlySet<TakeDownReason> = new Set<TakeDownReason>(["noPrice", "graded"]);

/**
 * `versionChange`: the write put a copy on another card
 * (`copyVersion.changeVersion`), so what the card itself lacks is said of "the
 * version you picked". Any other write names "this card": it can be why a
 * title is too long too (a slab's grade ends a MySlabs title).
 */
function sentence(said: ReasonSaid, versionChange: boolean): string {
  const platforms = joined(said.platforms.map((p) => PLATFORM_NAME[p]));
  const myslabsOnly = said.platforms.length === 1 && said.platforms[0] === "myslabs";
  switch (said.reason) {
    case "noPhoto":
      return `${platforms} listings need a photo, and this leaves none.`;
    case "noPrice":
      return myslabsOnly
        ? `${platforms} needs the card's own price. The common price doesn't count there.`
        : `${platforms} listings need a price, and this leaves none.`;
    case "belowMinimum":
      return `This leaves ${said.count === 1 ? "it" : "them"} priced under your ${platforms} minimum of ${dollars(said.minimumCents ?? 0)}.`;
    case "graded":
      return myslabsOnly
        ? `${platforms} can't take this slab's grade or cert number.`
        : `NeonBinder can't list this graded card on ${platforms}.`;
    case "noCondition":
      return `${platforms} listings need a condition, and this card would have none.`;
    case "titleTooLong":
      return versionChange
        ? `The version you picked has a title too long for ${platforms}.`
        : `This card's title is too long for ${platforms}.`;
    case "noLeague":
      return `${platforms} listings need a league, and this card doesn't have one yet. Our crew sets it.`;
    case "noLink":
      return versionChange
        ? `The version you picked isn't linked to ${platforms} yet.`
        : `This card isn't linked to ${platforms} yet.`;
    case "noYear":
      return versionChange
        ? `${platforms} needs a year, and the version you picked has none it can use.`
        : `${platforms} needs a year, and this card has none it can use.`;
  }
}

/**
 * The refusal in plain words: one sentence per reason, naming the
 * marketplaces, then when it happens, then (eBay) what going back up costs.
 * `listings` is how many come down.
 */
export function takeDownMessage(
  entries: readonly TakeDownEntry[],
  listings: number,
  versionChange = false,
): string {
  const groups = new Map<string, ReasonSaid>();
  for (const e of entries) {
    const own = e.platform === "myslabs" && MYSLABS_OWN_WORDS.has(e.reason);
    const key = own ? `${e.reason}|myslabs` : e.reason;
    const group = groups.get(key) ?? { reason: e.reason, platforms: [], count: 0, minimumCents: e.minimumCents };
    group.platforms.push(e.platform);
    group.count += e.count;
    groups.set(key, group);
  }
  const said = [...groups.values()].map((group) => sentence(group, versionChange));
  const one = listings === 1;
  said.push(one ? "The listing comes down on the next sync." : `${listings} listings come down on the next sync.`);
  if (entries.some((e) => e.platform === "ebay")) {
    said.push(
      one
        ? "If it goes back up, eBay gives it a new item number and no watchers."
        : "If they go back up, eBay gives them new item numbers and no watchers.",
    );
  }
  return said.join(" ");
}

/**
 * `setMinimum`'s refusal: how many live MySlabs listings the new minimum takes
 * down. A walk cut short before it found one (`count` 0) says there may be some.
 */
export function minimumTakeDownMessage(count: number, minimumCents: number, capped: boolean): string {
  if (count === 0) {
    return `Some ${PLATFORM_NAME.myslabs} listings may be priced under ${dollars(minimumCents)}. Any priced under it come down on the next sync.`;
  }
  const what = `${capped ? "At least " : ""}${count} ${PLATFORM_NAME.myslabs} ${count === 1 ? "listing is" : "listings are"} priced under ${dollars(minimumCents)}.`;
  return `${what} ${count === 1 ? "It comes" : "They come"} down on the next sync.`;
}
