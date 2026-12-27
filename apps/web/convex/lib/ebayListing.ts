/**
 * NEO-415 — eBay listing rules, pure and env-free (no db, no fetch), so the
 * drain, the settings actions and the order poll all read the same rules and
 * a unit test can pin them without Convex.
 *
 * eBay is a CARD-level platform: NB makes one listing per (owner, card,
 * condition bucket) on the collector's own account, keyed by a SKU NB owns
 * (`NB2-<cardId>-<bucket>`). Nothing here reads a marketplace value to decide
 * NB behaviour; eBay answers are narrowed to the few fields NB needs and
 * otherwise ignored (product invariant 4).
 *
 * Shapes verified against eBay's published OpenAPI documents (Sell Inventory
 * v1, Sell Account v1, Sell Fulfillment v1, Commerce Taxonomy v1, Sell
 * Metadata v1), https://developer.ebay.com/api-docs/ ; where a value is NOT in
 * those documents it says so beside it.
 */
import type { Id } from "../_generated/dataModel";
import type { NbCondition } from "./bscConditions";
import { tableNumberOf } from "./convexIdCodec";
import { bscListedText } from "./bscOrders";
import { boundShipments, carrierFromCode, readTrackingNumber, type SaleShipment } from "./saleShipments";
import { compareCopiesOldestFirst, type AgedCopy } from "./listingCopyOrder";
import { keeperOfCardListing, stackedDetailOf } from "./distinctCopies";
import { descriptionAsHtml } from "./listingDescriptionHtml";
import { hasListingCondition, listingFloorCents } from "./listingReadiness";
import { canLendPhoto, pickPhotoCopy } from "./listingPhotoLender";
import { attributeLongForm, attributeShownText, cardTraits, type CardTraits } from "./cardAttributes";
import { tagMeaningOf, type AttributeTagEntry } from "./attributeTags";
import { parseCardThickness } from "../features/deriveCardFeatures";

// ── Constants ───────────────────────────────────────────────────────────────

/** eBay US marketplace (the only one NB lists on). */
export const EBAY_MARKETPLACE_ID = "EBAY_US";
/** Every listing's language (the `Content-Language` header too). */
export const EBAY_LOCALE = "en_US";
export const EBAY_CONTENT_LANGUAGE = "en-US";
/** Default category tree for EBAY_US. */
export const EBAY_CATEGORY_TREE_ID = "0";
/**
 * "Sports Trading Card Singles". Verified as the leaf for single sports cards
 * on EBAY_US (eBay's condition-descriptor guide uses it as the example
 * category); its aspects are re-read at runtime (`requiredAspectNames`).
 */
export const EBAY_CARD_CATEGORY_ID = "261328";
/** eBay caps a bulk request at 25 entries (bulk* methods, Sell Inventory v1). */
export const EBAY_BULK_LIMIT = 25;
/** eBay SKU cap (InventoryItem.sku maxLength). */
export const EBAY_SKU_MAX = 50;
/** eBay title cap (Product.title maxLength). */
export const EBAY_TITLE_MAX = 80;
/** eBay description cap, characters (Product.description maxLength 4000 for an item). */
export const EBAY_DESCRIPTION_MAX = 4000;
/** NB's floor for a listing price: eBay will not take less in this category. */
export const EBAY_MIN_PRICE_CENTS = 99;
/** At or above this a card uses the "$20 and up" shipping slot (ESE covers items under $20). */
export const EBAY_ESE_PRICE_CAP_CENTS = 2000;
/** eBay Standard Envelope's shipping service code. */
export const EBAY_ESE_SERVICE_CODE = "US_eBayStandardEnvelope";
/** Aspect values NB never sends longer than this (`features/listingLimits.ASPECT_VALUE_MAX`). */
export const EBAY_ASPECT_VALUE_MAX = 65;

/**
 * Ungraded trading cards list as condition id 4000, whose Inventory API enum
 * is `USED_VERY_GOOD` (eBay "Item condition ID and name values": 4000 is
 * "Ungraded" in the trading-card categories). The card's real state rides in
 * the Card Condition descriptor below.
 */
export const EBAY_UNGRADED_CONDITION = "USED_VERY_GOOD";
/** Condition descriptor "Card Condition" (id 40001, eBay's descriptor guide). */
export const EBAY_CARD_CONDITION_DESCRIPTOR = "40001";

// ── Condition buckets ───────────────────────────────────────────────────────

/** NB's eBay condition buckets, one listing each. */
export type EbayConditionCode = "NM" | "EX" | "VG" | "PR";
export const EBAY_CONDITION_CODES: readonly EbayConditionCode[] = ["NM", "EX", "VG", "PR"];

/** NB condition → bucket. Mint and Near Mint share one; Very Good and Good share one. */
const BUCKET_OF: Record<NbCondition, EbayConditionCode> = {
  Mint: "NM",
  "Near Mint": "NM",
  Excellent: "EX",
  "Very Good": "VG",
  Good: "VG",
  Poor: "PR",
};

/**
 * Bucket → Card Condition descriptor value id. From eBay's condition
 * descriptor values for 40001: 400010 "Near mint or better", 400011
 * "Excellent", 400012 "Very good", 400013 "Poor". UNVERIFIED against a live
 * `getItemConditionPolicies` answer (the published spec documents the shape,
 * not the ids); a wrong id is refused per item and reported as `rejected`.
 */
export const EBAY_DESCRIPTOR_VALUE: Record<EbayConditionCode, string> = {
  NM: "400010",
  EX: "400011",
  VG: "400012",
  PR: "400013",
};

export function ebayBucketOf(condition: NbCondition): EbayConditionCode {
  return BUCKET_OF[condition];
}

/** Every NB condition that folds into `code` (what a sale may lower). */
export function nbConditionsOfBucket(code: string): NbCondition[] {
  return (Object.entries(BUCKET_OF) as Array<[NbCondition, EbayConditionCode]>)
    .filter(([, bucket]) => bucket === code)
    .map(([condition]) => condition);
}

export function isEbayConditionCode(value: string): value is EbayConditionCode {
  return (EBAY_CONDITION_CODES as readonly string[]).includes(value);
}

// ── SKU ─────────────────────────────────────────────────────────────────────

export const EBAY_SKU_PREFIX = "NB2";
/** NEO-979: a distinct copy's own listing, keyed by the copy. */
export const EBAY_COPY_SKU_PREFIX = "NB3";
/**
 * NEO-979: the card's shared listing when its `NB2-` one already belongs to a
 * distinct copy (`assignEbaySkus`).
 */
export const EBAY_SHARED_SKU_PREFIX = "NB4";
const EBAY_SKU_SHAPE = /^NB[24]-([0-9a-z]{31,37})-(NM|EX|VG|PR)$/;
const EBAY_COPY_SKU_SHAPE = /^NB3-([0-9a-z]{31,37})-(NM|EX|VG|PR)$/;

/** `NB2-<cardId>-<bucket>`. Throws on a card id that is not a Convex id (a caller bug). */
export function buildEbaySku(cardId: Id<"cardChecklist"> | string, code: EbayConditionCode): string {
  if (tableNumberOf(cardId) === null) throw new Error("buildEbaySku: cardId is not a Convex id");
  const sku = `${EBAY_SKU_PREFIX}-${cardId}-${code}`;
  if (sku.length > EBAY_SKU_MAX) throw new Error("buildEbaySku: SKU longer than 50 characters");
  return sku;
}

/** How the fold and the hand-out write SKUs. The drain's own check the id is Convex's. */
export interface EbaySkuBuilders {
  card: (cardId: Id<"cardChecklist"> | string, code: EbayConditionCode) => string;
  shared: (cardId: Id<"cardChecklist"> | string, code: EbayConditionCode) => string;
  copy: (copyId: Id<"collectionCopies"> | string, code: EbayConditionCode) => string;
}

const CHECKED_SKUS: EbaySkuBuilders = {
  card: (cardId, code) => buildEbaySku(cardId, code),
  shared: (cardId, code) => buildEbaySharedSku(cardId, code),
  copy: (copyId, code) => buildEbayCopySku(copyId, code),
};

/**
 * The same SKUs, never refused: for the take-down check (`lib/listingTakeDown`,
 * NEO-973), which only matches them against NB's own link rows and must not
 * fail a collector's write over an id's shape.
 */
export const UNCHECKED_EBAY_SKUS: EbaySkuBuilders = {
  card: (cardId, code) => `${EBAY_SKU_PREFIX}-${cardId}-${code}`,
  shared: (cardId, code) => `${EBAY_SHARED_SKU_PREFIX}-${cardId}-${code}`,
  copy: (copyId, code) => ebayCopySkuOf(copyId, code),
};

/** The SKU a copy's own listing would have, unchecked: for looking its link row up. */
export function ebayCopySkuOf(copyId: Id<"collectionCopies"> | string, code: EbayConditionCode): string {
  return `${EBAY_COPY_SKU_PREFIX}-${copyId}-${code}`;
}

/** `NB3-<copyId>-<bucket>`: one distinct copy's listing (NEO-979). */
export function buildEbayCopySku(copyId: Id<"collectionCopies"> | string, code: EbayConditionCode): string {
  if (tableNumberOf(copyId) === null) throw new Error("buildEbayCopySku: copyId is not a Convex id");
  return ebayCopySkuOf(copyId, code);
}

/** `NB4-<cardId>-<bucket>` (`EBAY_SHARED_SKU_PREFIX`). */
export function buildEbaySharedSku(cardId: Id<"cardChecklist"> | string, code: EbayConditionCode): string {
  return buildEbaySku(cardId, code).replace(EBAY_SKU_PREFIX, EBAY_SHARED_SKU_PREFIX);
}

/** The parts of a distinct copy's SKU, or null for anything else. Shape-checked only, like `parseEbaySku`. */
export function parseEbayCopySku(
  sku: string | null | undefined,
): { copyId: string; conditionCode: EbayConditionCode } | null {
  const m = typeof sku === "string" ? EBAY_COPY_SKU_SHAPE.exec(sku.trim()) : null;
  if (!m || tableNumberOf(m[1]) === null) return null;
  return { copyId: m[1], conditionCode: m[2] as EbayConditionCode };
}

/** The condition bucket any NB eBay SKU names (a card's or a copy's), or null for a SKU that is not NB's. */
export function ebaySkuCondition(sku: string | null | undefined): EbayConditionCode | null {
  return (parseEbaySku(sku) ?? parseEbayCopySku(sku))?.conditionCode ?? null;
}

/**
 * The parts of an NB eBay card SKU, or null for anything else (a SKU the seller
 * typed, another tool's, a BSC `NB1-` SKU). The card id is shape-checked only:
 * the caller must still `normalizeId` it and check the link row.
 */
export function parseEbaySku(sku: string | null | undefined): { cardId: string; conditionCode: EbayConditionCode } | null {
  if (typeof sku !== "string") return null;
  const trimmed = sku.trim();
  if (trimmed.length === 0 || trimmed.length > EBAY_SKU_MAX) return null;
  const m = EBAY_SKU_SHAPE.exec(trimmed);
  if (!m) return null;
  const [, cardId, code] = m;
  if (tableNumberOf(cardId) === null) return null;
  return { cardId, conditionCode: code as EbayConditionCode };
}

// ── Fold copies into listings ───────────────────────────────────────────────

/** A copy as the eBay fold reads it (the drain's `variantCopiesPage` row). */
export interface EbayListingCopy extends AgedCopy {
  copyId: Id<"collectionCopies">;
  homeId: Id<"collectionContainers">;
  cardId: Id<"cardChecklist">;
  /** Its home is a LISTED box (`listingOutbox.listsOnMarketplaces`). */
  homeIsBox: boolean;
  graded: boolean;
  quantity: number;
  condition?: NbCondition;
  minPriceCents?: number;
  hasPhotos: boolean;
  /** NEO-979: its own item (`distinctCopies.isDistinctCopy`), so its own listing. */
  distinct?: boolean;
  /** NEO-979: a distinct copy of a card with a print run of 1. */
  oneOfOne?: boolean;
  serialNumber?: string;
  listingLabel?: string;
}

/** One eBay listing's worth of NB stock. */
export interface EbayTarget {
  cardId: Id<"cardChecklist">;
  conditionCode: EbayConditionCode;
  sku: string;
  quantity: number;
  /** Highest floor among the folded copies, raised to eBay's minimum; null = no floor at all. */
  priceCents: number | null;
  /**
   * The oldest copy folded in that has photos: they are the listing's. With
   * none, the oldest lender's (`listingPhotoLender`, NEO-973); else null.
   */
  photoCopyId: Id<"collectionCopies"> | null;
  /** NEO-979: the one distinct copy this listing is for, and what its title adds. Absent on a shared listing. */
  copy?: { copyId: Id<"collectionCopies">; serialNumber?: string; listingLabel?: string };
}

/**
 * Why the drain held a (card, bucket) back. `sharedTitle` (NEO-979): another
 * distinct copy of the card already lists under this very title. `noLeague` (NEO-569): the card has
 * no NB league while its sport has leagues to pick from (`ebayLeagueMissing`);
 * an admin sets it on the card, the collector can only report it.
 * `noAutographType` (NEO-978): signed, and nobody has said on card or sticker.
 * `titleTooLong` (NEO-535): the title is over eBay's limit and is held, not cut.
 */
export type EbayHoldReason =
  | "graded"
  | "noCondition"
  | "noPrice"
  | "noPhoto"
  | "missingAspect"
  | "noLeague"
  | "rejected"
  | "titleTooLong"
  | "noAutographType"
  | "sharedTitle";

export interface EbayHold {
  cardId: Id<"cardChecklist">;
  /** NEO-979: the distinct copy a `sharedTitle`, `noPrice` or `noPhoto` (NEO-973) hold is about; a shared listing's names none. */
  copyId?: Id<"collectionCopies">;
  reason: EbayHoldReason;
  /** NB-written; for `missingAspect` it names the field. */
  detail?: string;
  /** The bucket held back, when one is known. */
  conditionCode?: EbayConditionCode;
}

/**
 * Folds the owner's copies of one variant into eBay targets: copies in LISTED
 * boxes only, raw only (graded is held back, NEO-373), grouped by (card,
 * bucket). Quantity is the sum; price is the highest floor
 * (`listingFloorCents`, the add gate's rule) raised to `EBAY_MIN_PRICE_CENTS`.
 * A group with no floor is held back `noPrice`, a copy with no condition
 * `noCondition`, a group with no photo to show `noPhoto` (eBay needs a
 * picture; NEO-427: any copy in the group can supply it; NEO-973: failing
 * that, a raw copy of the card outside the listed boxes, in the exact
 * condition of one of the group's boxed copies, lends its own). NEO-979: a
 * distinct copy (a 1/1, or one with a serial number) never groups: it is a
 * target of its own, quantity one, with its own price and photos only, so it
 * never borrows. Targets come back for held groups too, with a null price or
 * photo copy: the drain holds them and withdraws a live listing of one
 * (NEO-973).
 */
export function foldEbayTargets(input: {
  copies: readonly EbayListingCopy[];
  commonPriceCents: number | null | undefined;
  skus?: EbaySkuBuilders;
}): { targets: EbayTarget[]; holds: EbayHold[] } {
  const skus = input.skus ?? CHECKED_SKUS;
  const holds: EbayHold[] = [];
  const holdKeys = new Set<string>();
  const hold = (h: EbayHold) => {
    const key = `${h.cardId}|${h.reason}|${h.conditionCode ?? ""}|${h.copyId ?? ""}`;
    if (holdKeys.has(key)) return;
    holdKeys.add(key);
    holds.push(h);
  };
  const groups = new Map<string, { cardId: Id<"cardChecklist">; code: EbayConditionCode; copies: EbayListingCopy[] }>();
  // NEO-973: copies outside the listed boxes, by the same key: photos only.
  const lenders = new Map<string, EbayListingCopy[]>();
  const distinct: Array<{ copy: EbayListingCopy; code: EbayConditionCode }> = [];
  for (const copy of input.copies) {
    if (!copy.homeIsBox) {
      if (!canLendPhoto(copy)) continue;
      const key = `${copy.cardId}|${ebayBucketOf(copy.condition)}`;
      const lent = lenders.get(key);
      if (lent) lent.push(copy);
      else lenders.set(key, [copy]);
      continue;
    }
    if (!Number.isInteger(copy.quantity) || copy.quantity < 1) continue;
    if (copy.graded) {
      hold({ cardId: copy.cardId, reason: "graded" });
      continue;
    }
    if (copy.condition === undefined || !hasListingCondition(copy.condition)) {
      hold({ cardId: copy.cardId, reason: "noCondition" });
      continue;
    }
    const code = ebayBucketOf(copy.condition);
    if (copy.distinct) {
      distinct.push({ copy, code });
      continue;
    }
    const key = `${copy.cardId}|${code}`;
    const group = groups.get(key);
    if (group) group.copies.push(copy);
    else groups.set(key, { cardId: copy.cardId, code, copies: [copy] });
  }
  const targets: EbayTarget[] = [];
  for (const { cardId, code, copies } of groups.values()) {
    const sorted = [...copies].sort((a, b) => compareCopiesOldestFirst(a, b));
    let quantity = 0;
    let floor: number | null = null;
    for (const c of sorted) {
      quantity += c.quantity;
      const f = listingFloorCents(c.minPriceCents, input.commonPriceCents);
      if (f !== null && (floor === null || f > floor)) floor = f;
    }
    targets.push({
      cardId,
      conditionCode: code,
      sku: skus.card(cardId, code),
      quantity,
      priceCents: floor === null ? null : Math.max(floor, EBAY_MIN_PRICE_CENTS),
      photoCopyId: pickPhotoCopy(sorted, lenders.get(`${cardId}|${code}`)),
    });
  }
  distinct.sort((a, b) => compareCopiesOldestFirst(a.copy, b.copy));
  for (const { copy, code } of distinct) {
    const floor = listingFloorCents(copy.minPriceCents, input.commonPriceCents);
    // Identical 1/1s folded onto one line: one lists, and the rest are said, not dropped.
    if (copy.quantity > 1) {
      hold({ cardId: copy.cardId, reason: "sharedTitle", detail: stackedDetailOf(copy), conditionCode: code, copyId: copy.copyId });
    }
    targets.push({
      cardId: copy.cardId,
      conditionCode: code,
      sku: skus.copy(copy.copyId, code),
      quantity: 1,
      priceCents: floor === null ? null : Math.max(floor, EBAY_MIN_PRICE_CENTS),
      photoCopyId: copy.hasPhotos ? copy.copyId : null,
      copy: {
        copyId: copy.copyId,
        ...(copy.serialNumber !== undefined ? { serialNumber: copy.serialNumber } : {}),
        ...(copy.listingLabel !== undefined ? { listingLabel: copy.listingLabel } : {}),
      },
    });
  }
  return { targets, holds };
}

/** What `assignEbaySkus` reads of a link row. */
export interface EbaySkuLink {
  status: "draft" | "live" | "ended";
  /** The distinct copy the listing belongs to, once NB has said so. */
  copyId: string | null;
  images: ReadonlyArray<{ photoToken: string }>;
  pushed?: { quantity: number } | null;
  /** The copy whose photos the listing carries, when NB knows. */
  photoCopyId?: string | null;
}

/**
 * NEO-979 — hands each card's existing `NB2-` listing on (`keeperOfCardListing`):
 * its owner copy takes that SKU, and ordinary copies it no longer stands for
 * take the `NB4-` one. Changes `sku` on the targets in place.
 */
export function assignEbaySkus(input: {
  targets: EbayTarget[];
  linkOf: (sku: string) => EbaySkuLink | null;
  /** The photo keys of some distinct copies (as `images[].photoToken` names them). */
  photoKeysOf: (copyId: string) => readonly string[];
  copies: readonly EbayListingCopy[];
  skus?: EbaySkuBuilders;
}): void {
  const skus = input.skus ?? CHECKED_SKUS;
  const byBucket = new Map<string, EbayTarget[]>();
  for (const t of input.targets) {
    const key = `${t.cardId}|${t.conditionCode}`;
    byBucket.set(key, [...(byBucket.get(key) ?? []), t]);
  }
  const copyById = new Map(input.copies.map((c) => [c.copyId as string, c]));
  for (const bucket of byBucket.values()) {
    const { cardId, conditionCode } = bucket[0];
    const cardSku = skus.card(cardId, conditionCode);
    const link = input.linkOf(cardSku);
    if (link === null) continue;
    // A copy with a live listing of its own is never handed a second one.
    const hasOwnLive = (t: EbayTarget) => input.linkOf(t.sku)?.status === "live";
    const shared = bucket.find((t) => t.copy === undefined);
    const own = bucket.filter((t) => t.copy !== undefined);
    const tokens = new Set(link.images.map((i) => i.photoToken));
    const keeper = keeperOfCardListing({
      ownerCopyId: link.copyId,
      // A draft may be up all the same (a run that died before it recorded the publish).
      out: link.status !== "ended",
      onlyPictured: link.status === "live" && link.images.length > 0,
      pushedQuantity: link.pushed?.quantity,
      photoCopyId: link.photoCopyId,
      hasShared: shared !== undefined,
      // A photo of their own, or (NEO-973) a listing that shows none of the distinct copies:
      // one sent with a borrowed photo is the ordinary copies' still.
      sharedHasPhotos:
        shared !== undefined &&
        shared.photoCopyId !== null &&
        (copyById.get(shared.photoCopyId)?.homeIsBox !== false ||
          (link.photoCopyId != null && !own.some((t) => t.copy?.copyId === link.photoCopyId))),
      distinct: own.filter((t) => !hasOwnLive(t)).flatMap((t) => copyById.get(t.copy!.copyId) ?? []),
      isPictured: (copyId) => input.photoKeysOf(copyId).some((k) => tokens.has(k)),
    });
    if (shared && keeper.sharedMoves) shared.sku = skus.shared(cardId, conditionCode);
    // Its own live listing (one that followed it here by Change version) stays its listing.
    const heir = own.find((t) => t.copy?.copyId === keeper.copyId);
    if (heir && !hasOwnLive(heir)) heir.sku = cardSku;
  }
}

// ── Money ───────────────────────────────────────────────────────────────────

/** Cents → eBay's decimal string ("12.50"). */
export function centsToEbayValue(cents: number): string {
  const whole = Math.floor(cents / 100);
  const rest = Math.abs(cents % 100);
  return `${whole}.${rest.toString().padStart(2, "0")}`;
}

/** eBay Amount.value ("12.5", "0.99") → integer cents, or null for anything else. */
export function ebayValueToCents(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = /^(-?)(\d{1,9})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!m) return null;
  const cents = Number(m[2]) * 100 + Number((m[3] ?? "0").padEnd(2, "0"));
  return m[1] === "-" ? -cents : cents;
}

// ── Aspects ─────────────────────────────────────────────────────────────────

/** The NB facts a listing's aspects are built from (all NB data). */
export interface EbayAspectFacts {
  sport?: string;
  playerNames?: readonly string[];
  teamNames?: readonly string[];
  /** `features.season`, e.g. "1988" or "2021-22". */
  season?: string;
  manufacturer?: string;
  /** NEO-272: the manufacturer row is the all-brands filter, not a brand. */
  manufacturerBrandUnknown?: boolean;
  setName?: string;
  insertName?: string;
  /**
   * NEO-569: the card's own NB league (`cardChecklist.leagueId`), as
   * `ebayLeagueValue` says it. NB data, never read back from eBay.
   */
  league?: string;
  cardNumber: string;
  parallelName?: string;
  /** NEO-693: the card's chips (`cardChecklist.attributes`), the one record of its traits. */
  attributes?: readonly string[];
  /**
   * NEO-743 / NEO-915: what the `attributeTags` table says about this card's
   * chips that have a row (the name goes in Features, else the chip; a tag with
   * neither is left out). The card's own slice, resolved by the caller. Absent:
   * every such chip is unknown and goes as stored. A tag whose chip is RC reads
   * as the RC chip.
   */
  attributeTags?: readonly AttributeTagEntry[];
  /** `features.autographed`: the autograph FORMAT ("On Card" / "Sticker/Label"); read only while AU is on. */
  autographed?: string;
  /**
   * NEO-773: `features.cardThickness`, whole points as stored ("35"); "35pt"
   * reads the same. Goes to eBay as "<n>pt" only when it parses.
   */
  cardThickness?: string;
  /** `cardChecklist.cardVariation`: a variation's name. */
  cardVariation?: string;
  /** `cardChecklist.variationOfCardId`: the card this one varies. */
  variationOfCardId?: string;
  /** `cardChecklist.cardError`: the detail of an ERR / UER chip. */
  cardError?: string;
  printRun?: number;
  /**
   * NEO-714: `cardChecklist.unnumberedPrintRun`, a known print run that is not
   * serial numbered. Fills the Print Run aspect only when the card has no /N.
   */
  unnumberedPrintRun?: number;
}

/**
 * NEO-693 (Jason, 2026-11-29): "Ebay has preset values but it also accepts
 * free form values so we should be filling in all attributes". The word eBay
 * Features gets for the chips whose shown text is not the word (everything
 * else goes as `attributeLongForm` / `attributeShownText` say, or as stored).
 */
const EBAY_FEATURE_WORDS: Readonly<Record<string, string>> = {
  ERR: "Error",
  UER: "Uncorrected Error",
  EXCH: "Exchange",
  FY: "First Year",
};

/**
 * Every attribute the card has, as its word: Rookie and Short Print first
 * (production's order), then Relic, Reprint, Case Hit, Prospect, Variation,
 * then every other chip in stored order. Never `unmatched-*`, a raw print-run
 * token or NUM (`cardTraits` leaves those out). Deduped.
 */
export function ebayFeatureWords(
  traits: CardTraits,
  tags?: readonly AttributeTagEntry[],
): string[] {
  const words: string[] = [];
  if (traits.rookie) {
    words.push("Rookie");
    // NEO-915 — a tag whose chip is RC is the rookie trait; like any named tag
    // it sends its name too (an unnamed one sends nothing: "Rookie" stands for
    // the chip, so RC is never sent twice).
    for (const entry of tags ?? []) {
      const { chip, name } = entry.meaning;
      if (name !== undefined && chip !== undefined && chip.trim().toUpperCase() === "RC") {
        words.push(name);
      }
    }
  }
  if (traits.shortPrint) words.push("Short Print");
  if (traits.relic) words.push("Relic");
  if (traits.reprint) words.push(attributeShownText("REPRINT"));
  if (traits.caseHit) words.push(attributeShownText("CASEHIT"));
  if (traits.prospect) words.push(attributeShownText("PROSPECT"));
  if (traits.variation.isVariation) words.push(attributeLongForm("VAR") ?? "Variation");
  for (const token of traits.other) {
    // NEO-743 / NEO-915 — a tag the vocabulary defines goes as its name, else
    // its chip; one with neither is left out. The card-type chips are tags with
    // today's words as names, so they send what they always sent. An unknown
    // chip goes as stored, as it always did.
    const meaning = tagMeaningOf(tags, token);
    if (meaning !== undefined) {
      const word = meaning.name ?? meaning.chip;
      if (word !== undefined) words.push(word);
      continue;
    }
    words.push(EBAY_FEATURE_WORDS[token.toUpperCase()] ?? attributeLongForm(token) ?? attributeShownText(token));
  }
  return [...new Set(words)];
}

function clean(value: string | undefined | null): string | null {
  if (typeof value !== "string") return null;
  const t = value.trim();
  return t.length > 0 ? t : null;
}

/**
 * NB facts → eBay item aspects (name → values). The aspect NAMES are eBay's
 * (the category's aspect list); every VALUE is NB's own data, verbatim. A
 * value longer than `EBAY_ASPECT_VALUE_MAX` (or the aspect's own
 * `maxLength`) is DROPPED, never cut: a cut value would be NB inventing data.
 * If that leaves a required aspect empty, `missingRequiredAspects` names it.
 */
export function buildEbayAspects(
  facts: EbayAspectFacts,
  maxLengths: ReadonlyMap<string, number> = new Map(),
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const put = (name: string, values: ReadonlyArray<string | null | undefined>) => {
    const cap = Math.min(EBAY_ASPECT_VALUE_MAX, maxLengths.get(name) ?? EBAY_ASPECT_VALUE_MAX);
    const kept = [...new Set(values.map(clean).filter((v): v is string => v !== null && v.length <= cap))];
    if (kept.length > 0) out[name] = kept.slice(0, 30);
  };
  const season = clean(facts.season);
  const setName = clean(facts.setName);
  const manufacturer = facts.manufacturerBrandUnknown ? null : clean(facts.manufacturer);
  put("Sport", [facts.sport]);
  put("Player/Athlete", facts.playerNames ?? []);
  put("Team", facts.teamNames ?? []);
  // NEO-569: eBay prefers its own League values but takes free text, so NB's
  // league goes as NB writes it. New in NEO-569: it changes the content
  // fingerprint of every live listing whose card has a league, so each of
  // those is re-sent once (item only) on its next sync.
  put("League", [facts.league]);
  put("Manufacturer", [manufacturer]);
  put("Set", [setName ? [season, setName].filter(Boolean).join(" ") : null]);
  put("Season", [season]);
  // Only a plain four-digit year: "2021-22" is a season, not a year.
  put("Year Manufactured", [season && /^\d{4}$/.test(season) ? season : null]);
  put("Card Number", [facts.cardNumber]);
  const parallel = clean(facts.parallelName);
  if (parallel && parallel.toLowerCase() !== "base") put("Parallel/Variety", [parallel]);
  put("Insert Set", [facts.insertName]);
  const traits = cardTraits({
    attributes: facts.attributes,
    features: facts.autographed !== undefined ? { autographed: facts.autographed } : null,
    cardVariation: facts.cardVariation,
    variationOfCardId: facts.variationOfCardId,
    cardError: facts.cardError,
  }, facts.attributeTags);
  put("Features", ebayFeatureWords(traits, facts.attributeTags));
  // NEO-693 D7: the AU chip is the record of a signature; the format is a
  // detail sent only when it is a real one.
  put("Autographed", [traits.autograph ? "Yes" : "No"]);
  if (traits.autographFormat) put("Autograph Format", [traits.autographFormat === "On Card" ? "On Card" : "Sticker"]);
  // NEO-714 (Jason, 2026-12-01): "We do want to fill in ebay since it is a known
  // print run"; a card with a serial /N too keeps the /N, so the unnumbered run
  // fills the aspect only when there is none.
  if (typeof facts.printRun === "number" && Number.isInteger(facts.printRun) && facts.printRun > 0) {
    put("Print Run", [String(facts.printRun)]);
  } else if (
    typeof facts.unnumberedPrintRun === "number" &&
    Number.isInteger(facts.unnumberedPrintRun) &&
    facts.unnumberedPrintRun > 0
  ) {
    put("Print Run", [String(facts.unnumberedPrintRun)]);
  }
  // NEO-773 (Jason, 2026-12-09): "we need to ensure we are sending "20pt" to
  // ebay as that is how they need the value." Only a value that parses goes.
  const thicknessPt = parseCardThickness(facts.cardThickness);
  if (thicknessPt !== undefined) put("Card Thickness", [`${thicknessPt}pt`]);
  put("Type", ["Sports Trading Card"]);
  put("Graded", ["No"]);
  return out;
}

/**
 * NEO-569 — the League aspect's value for the card's league row: its
 * abbreviation ("MLB"), else its name. Blank parts count as absent; no row
 * (no `leagueId`, or the row is gone) is no value.
 */
export function ebayLeagueValue(league: { name: string; abbreviation?: string } | null | undefined): string | undefined {
  if (!league) return undefined;
  return clean(league.abbreviation) ?? clean(league.name) ?? undefined;
}

/**
 * NEO-569 — does the card go on eBay without a league it should have? Only
 * when its sport has at least one NB league to choose from: a sport with none
 * lists without the aspect, as before. The drain holds such a card back
 * `noLeague` (a live listing stays up, untouched, as for every hold); it
 * never guesses a league, and BuySportsCards never reads this.
 */
export function ebayLeagueMissing(input: {
  league: string | undefined;
  sportHasLeagues: boolean;
  /** NEO-792: the sport row carries the teamless flag (`isTeamlessSport`); such a card lists without a League. */
  sportIsTeamless: boolean;
}): boolean {
  return input.sportHasLeagues && !input.sportIsTeamless && clean(input.league) === null;
}

/** Names of required aspects (`requiredAspectNames`) the built aspects leave empty. */
export function missingRequiredAspects(
  aspects: Readonly<Record<string, readonly string[]>>,
  required: readonly string[],
): string[] {
  return required.filter((name) => !(aspects[name]?.length));
}

/**
 * Narrows a Taxonomy `getItemAspectsForCategory` answer (AspectMetadata) to
 * the required aspect names and every aspect's max length. Anything
 * unreadable is skipped.
 */
export function readCategoryAspects(body: unknown): { required: string[]; maxLengths: Map<string, number> } {
  const required: string[] = [];
  const maxLengths = new Map<string, number>();
  const aspects = isRecord(body) && Array.isArray(body.aspects) ? body.aspects : [];
  for (const aspect of aspects.slice(0, 500)) {
    if (!isRecord(aspect)) continue;
    const name = typeof aspect.localizedAspectName === "string" ? aspect.localizedAspectName : null;
    if (!name || name.length > 100) continue;
    const constraint = isRecord(aspect.aspectConstraint) ? aspect.aspectConstraint : {};
    if (typeof constraint.aspectMaxLength === "number" && constraint.aspectMaxLength > 0) {
      maxLengths.set(name, constraint.aspectMaxLength);
    }
    if (constraint.aspectRequired === true) required.push(name);
  }
  return { required, maxLengths };
}

// ── Item content and its fingerprint ────────────────────────────────────────

/** The item text NB sends eBay. Its exact shape is in `contentFingerprint`, so it stays these two fields. */
export interface EbayListingText {
  title: string;
  description: string;
}

/**
 * The listing's text, or why the card can't go up as it is.
 *
 * NEO-535: the title is NB's stored title exactly (trimmed), never cut. A
 * title can be stored over eBay's 80 characters (flagged `titleOverLimit`,
 * waiting for a person in the set builder's Card titles), and a cut there
 * would chop the end off it, which is where the print run (`/5`) sits. Such
 * a card is refused here and held back by the drain instead.
 *
 * The description is NB's own text (the title when blank), as HTML (escaped,
 * line breaks as <br>) and capped to eBay's limit; it is not where the card's
 * identity lives.
 */
export type EbayListingTextResult =
  | { ok: true; text: EbayListingText }
  | { ok: false; reason: "titleTooLong"; titleLength: number };

export function ebayListingText(card: { listingTitle: string; listingDescription?: string }): EbayListingTextResult {
  const title = card.listingTitle.trim();
  if (title.length > EBAY_TITLE_MAX) return { ok: false, reason: "titleTooLong", titleLength: title.length };
  const described = card.listingDescription?.trim();
  // NEO-773 — eBay's description is HTML: escaped, line breaks as <br>, and the
  // cap counted on what is sent (`descriptionAsHtml`).
  const description = descriptionAsHtml(described && described.length > 0 ? described : title, EBAY_DESCRIPTION_MAX);
  return { ok: true, text: { title, description } };
}

/** A short stable fingerprint of what NB sent as item content (FNV-1a, hex). */
export function contentFingerprint(value: unknown): string {
  const text = stableJson(value);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0") + text.length.toString(16);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

// ── Policies ────────────────────────────────────────────────────────────────

export interface NarrowFulfillmentPolicy {
  id: string;
  name: string;
  domestic: Array<{ code: string; costCents: number | null; free: boolean }>;
}

/**
 * Narrows `getFulfillmentPolicies` (FulfillmentPolicyResponse) to id, name
 * and the DOMESTIC shipping services. Capped; unreadable entries skipped.
 */
export function readFulfillmentPolicies(body: unknown): NarrowFulfillmentPolicy[] {
  const list = isRecord(body) && Array.isArray(body.fulfillmentPolicies) ? body.fulfillmentPolicies : [];
  const out: NarrowFulfillmentPolicy[] = [];
  for (const p of list.slice(0, 200)) {
    if (!isRecord(p) || typeof p.fulfillmentPolicyId !== "string" || typeof p.name !== "string") continue;
    const domestic: NarrowFulfillmentPolicy["domestic"] = [];
    const options = Array.isArray(p.shippingOptions) ? p.shippingOptions : [];
    for (const o of options) {
      if (!isRecord(o) || o.optionType !== "DOMESTIC" || !Array.isArray(o.shippingServices)) continue;
      for (const s of o.shippingServices) {
        if (!isRecord(s) || typeof s.shippingServiceCode !== "string") continue;
        const cost = isRecord(s.shippingCost) ? ebayValueToCents(s.shippingCost.value) : null;
        domestic.push({ code: s.shippingServiceCode, costCents: cost, free: s.freeShipping === true });
      }
    }
    out.push({ id: p.fulfillmentPolicyId.slice(0, 64), name: p.name.slice(0, 64), domestic });
  }
  return out;
}

/**
 * What NB reads off a fulfillment policy for the two shipping slots.
 *   eseFit    it offers eBay Standard Envelope (a fit for cards under $20,
 *             alone or beside a tracked service, as NB's own "Envelope or
 *             Tracked" policy does)
 *   eseOnly   ESE is its ONLY domestic service, so it cannot ship a card of
 *             $20 or more (ESE covers items under $20): refused for $20+.
 *             A policy holding ESE plus a tracked service is not eseOnly.
 *   freeShipping any domestic service is free
 */
export function policyFitness(
  policy: NarrowFulfillmentPolicy,
  /** eBay's own name for each service code, from its shipping metadata (`description`); may be empty. */
  serviceNames: ReadonlyMap<string, string> = new Map(),
): {
  eseFit: boolean;
  eseOnly: boolean;
  freeShipping: boolean;
  summary: string;
} {
  const eseFit = policy.domestic.some((s) => s.code === EBAY_ESE_SERVICE_CODE);
  const eseOnly = policy.domestic.length > 0 && policy.domestic.every((s) => s.code === EBAY_ESE_SERVICE_CODE);
  const freeShipping = policy.domestic.some((s) => s.free || s.costCents === 0);
  const parts = policy.domestic.slice(0, 4).map((s) => {
    const name = ebayServiceLabel(s.code, serviceNames);
    const price =
      s.free || s.costCents === 0 ? "free" : s.costCents !== null ? `$${centsToEbayValue(s.costCents)}` : EBAY_CALCULATED_LABEL;
    return `${name}, ${price}`;
  });
  const summary = parts.length > 0 ? parts.join("; ") : "No domestic shipping";
  return { eseFit, eseOnly, freeShipping, summary: summary.slice(0, 160) };
}

/** How a calculated service's price reads on the picker: eBay prices it from the card's package weight. */
export const EBAY_CALCULATED_LABEL = "eBay's rate by weight";
/** A service eBay's metadata gave no name for. Never the raw code. */
export const EBAY_UNNAMED_SERVICE_LABEL = "eBay shipping";

/**
 * A shipping service as the collector reads it, never eBay's raw code:
 * Standard Envelope by NB's name for it; anything else by eBay's own name
 * from its shipping metadata; a code eBay gave no name for is "eBay shipping".
 */
export function ebayServiceLabel(code: string, serviceNames: ReadonlyMap<string, string>): string {
  if (code === EBAY_ESE_SERVICE_CODE) return "Standard Envelope";
  const name = serviceNames.get(code)?.replace(/\s+/g, " ").trim();
  return name ? name.slice(0, 60) : EBAY_UNNAMED_SERVICE_LABEL;
}

/** Code → eBay's own name, for the services its metadata named. */
export function ebayServiceNames(services: ReadonlyArray<{ code: string; description: string | null }>): Map<string, string> {
  const names = new Map<string, string>();
  for (const s of services) if (s.description && s.description.trim()) names.set(s.code, s.description);
  return names;
}

/** The shipping slot a price uses: $20.00 and up → the 20+ policy. */
export function fulfillmentSlotFor(priceCents: number): "under20" | "twentyPlus" {
  return priceCents >= EBAY_ESE_PRICE_CAP_CENTS ? "twentyPlus" : "under20";
}

// ── Shipping: cost type and package ─────────────────────────────────────────

/**
 * eBay's calculated-shipping cost type (Sell Account ShippingOption.costType:
 * "the shipping rate varies by the ship-to location and size and weight of
 * the package"). With it the policy carries no shipping cost; eBay prices
 * each order from the item's package and the seller's ship-from postal code.
 */
export const EBAY_COST_TYPE_CALCULATED = "CALCULATED";
export const EBAY_COST_TYPE_FLAT_RATE = "FLAT_RATE";

/**
 * Whether NB may make a calculated policy on `code`, by eBay's own shipping
 * metadata (Sell Metadata `getShippingServices`):
 *   not listed           false: NB cannot verify the service exists on this
 *                        account, so it makes nothing rather than ask eBay
 *                        for a service its metadata never offered
 *   listed, cost types   true only when CALCULATED is among them (case
 *                        ignored; eBay writes them loosely, e.g. "FLAT")
 *   listed, none given   true: the metadata says nothing about cost types,
 *                        so eBay decides when the policy is made
 */
export function ebayServiceTakesCalculated(
  services: ReadonlyArray<{ code: string; costTypes: readonly string[] }>,
  code: string,
): boolean {
  const service = services.find((s) => s.code === code);
  if (!service) return false;
  if (service.costTypes.length === 0) return true;
  return service.costTypes.some((t) => t.toUpperCase() === EBAY_COST_TYPE_CALCULATED);
}

/**
 * The carrier code a policy names beside a USPS service when eBay's metadata
 * gives none. Sell Account `ShippingService.shippingCarrierCode` takes an eBay
 * enum value; the contract calls it optional, but eBay's own live policies
 * (as `getFulfillmentPolicies` returns them) carry it beside every service.
 */
export const EBAY_USPS_CARRIER_FALLBACK = "USPS";
/**
 * The carrier NB names beside `US_eBayStandardEnvelope`, always, whatever
 * eBay's metadata lists: eBay's documented Standard Envelope policy body
 * pairs the envelope with carrier "USPS" (it rides USPS letter mail), and a
 * policy NB sent with the metadata's "eBay Send" was refused (20403).
 */
export const EBAY_ESE_CARRIER = "USPS";

/**
 * The carrier code for `code` as eBay's own shipping metadata lists it
 * (Metadata `ShippingService.shippingCarrier`, "the code for the shipping
 * carrier"), else `fallback`. Read by the exact service code, never by a
 * display name.
 */
export function ebayServiceCarrier(
  services: ReadonlyArray<{ code: string; carrier: string | null }>,
  code: string,
  fallback: string,
): string {
  const carrier = services.find((s) => s.code === code)?.carrier?.trim();
  return carrier ? carrier : fallback;
}

/** A shipping service as eBay's metadata lists it (`adapters/ebaySeller.getShippingServices`). */
export interface EbayMetadataService {
  code: string;
  description: string | null;
  carrier: string | null;
  international: boolean;
  validForSelling: boolean;
}

/** Lower case, trademark marks dropped, every run of other characters one space. */
function serviceWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/[™®©]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** The phrase that names the service, as words. */
const GROUND_ADVANTAGE_WORDS = "ground advantage";
/** USPS's own name for it (the carrier's name, not an eBay code). */
const GROUND_ADVANTAGE_NAME = "usps ground advantage";

/**
 * eBay's USPS Ground Advantage service, read from eBay's own shipping
 * metadata, never a hard-coded code: eBay kept older codes when USPS renamed
 * its ground services in 2023 (sellers report Ground Advantage behind
 * `USPSParcel`), so the code alone may not say "Ground Advantage" at all.
 * Only domestic services valid for selling count. In order, each step taking
 * exactly one service or passing its candidates on:
 *   1. code   the code names it ("groundadvantage", separators ignored);
 *             several → the ones whose code starts with "USPS"
 *   2. name   eBay's localized name is exactly "USPS Ground Advantage"
 *             (case, ™/® and a trailing "(…)" note ignored)
 *   3. words  the name says "ground advantage" and the carrier or the name
 *             says USPS
 * Still several at a step (or none anywhere) → null: NB never gives a tie to
 * the first candidate, and makes no tracked policy on a guess.
 */
export function ebayGroundAdvantageService(services: ReadonlyArray<EbayMetadataService>): EbayMetadataService | null {
  const pool = services.filter((s) => !s.international && s.validForSelling);
  const one = <T>(list: T[]): T | null => (list.length === 1 ? list[0] : null);

  const byCode = pool.filter((s) => serviceWords(s.code).replace(/ /g, "").includes("groundadvantage"));
  if (byCode.length === 1) return byCode[0];
  const uspsCodes = byCode.filter((s) => /^usps/i.test(s.code));
  if (uspsCodes.length === 1) return uspsCodes[0];
  // Several codes name it: the name decides among them; no code names it: among all.
  const named = byCode.length > 0 ? (uspsCodes.length > 0 ? uspsCodes : byCode) : pool;

  const nameOf = (s: EbayMetadataService) => serviceWords((s.description ?? "").replace(/\s*\([^)]*\)\s*$/, ""));
  const exact = named.filter((s) => nameOf(s) === GROUND_ADVANTAGE_NAME);
  if (exact.length > 0) return one(exact);

  const words = named.filter((s) => {
    const name = nameOf(s);
    if (!` ${name} `.includes(` ${GROUND_ADVANTAGE_WORDS} `)) return false;
    return /\busps\b/.test(serviceWords(s.description ?? "")) || serviceWords(s.carrier ?? "") === "usps";
  });
  return one(words);
}

/**
 * Package weights NB declares for a RAW card, in ounces (Jason, NEO-415).
 * Under $20 the card ships as a letter weighing what the collector set as
 * "weight of a single card" (`ebaySellerSettings.cardWeightOz`, whole ounces
 * 1–3, absent = 1): many sellers always send a 3 oz envelope because of
 * their packaging, and 3 oz is where eBay Standard Envelope tops out (a USPS
 * letter rule), so nothing heavier is accepted. At $20 and up it ships in a bubble mailer, always 6 oz.
 * Calculated shipping prices from these. Graded cards are held from eBay
 * today; when they list they need their own weight (a slab ships heavier),
 * so add a third package then rather than reusing either of these.
 */
export const EBAY_DEFAULT_CARD_WEIGHT_OZ = 1;
export const EBAY_MAX_CARD_WEIGHT_OZ = 3;
export const EBAY_MAILER_WEIGHT_OZ = 6;
/** NEO-773: a card thicker than this many points (strictly more) ships at 3 oz under $20. */
export const EBAY_THICK_CARD_OVER_PT = 20;

/** A "weight of a single card" NB accepts: a whole number of ounces, 1 to 3. */
export function isValidCardWeightOz(ounces: number): boolean {
  return Number.isInteger(ounces) && ounces >= 1 && ounces <= EBAY_MAX_CARD_WEIGHT_OZ;
}

/** Sell Inventory `packageWeightAndSize` as NB sends it. */
export interface EbayPackage {
  packageType: "LETTER" | "PACKAGE_THICK_ENVELOPE";
  weight: { value: number; unit: "OUNCE" };
  dimensions: { length: number; width: number; height: number; unit: "INCH" };
}

/**
 * `packageWeightAndSize` for a raw card under $20: a letter, 6 x 4 x 1 in,
 * weighing the collector's card weight. The dimensions are the ones the
 * operator's working production listings carry (Trading API: Letter, 6 x 4 x 1 in; the
 * thickness is a whole number there, and 1 is what eBay took). `packageType`
 * values are PackageTypeEnum's; the enum's values are not in the published
 * OpenAPI document (it links out). LETTER is what the operator's production
 * listings carry (under $20, accepted). eBay says calculated shipping needs
 * dimensions.
 */
export function ebayEnvelopePackage(cardWeightOz: number = EBAY_DEFAULT_CARD_WEIGHT_OZ): EbayPackage {
  const ounces = isValidCardWeightOz(cardWeightOz) ? cardWeightOz : EBAY_DEFAULT_CARD_WEIGHT_OZ;
  return {
    packageType: "LETTER",
    weight: { value: ounces, unit: "OUNCE" },
    dimensions: { length: 6, width: 4, height: 1, unit: "INCH" },
  };
}

/** The letter at the default weight (1 oz). */
export const EBAY_ENVELOPE_PACKAGE: EbayPackage = ebayEnvelopePackage();

/**
 * `packageWeightAndSize` for a raw card at $20 and up: a bubble mailer,
 * tracked, 6 oz whatever the card weight, 10 x 6 x 1 in.
 *
 * `PACKAGE_THICK_ENVELOPE` (NEO-798, eBay sandbox capture 2026-12-11, offer on a
 * CALCULATED "USPS Ground Advantage" fulfillment policy, this exact weight
 * and size): publishOffer answered 200 with a listingId. `PADDED_BAGS` on the
 * same item, offer and policy was refused at publishOffer, HTTP 400, errorId
 * 25101 "Invalid <ShippingPackage>.". Not probed: other package types, or a
 * FLAT_RATE policy.
 */
export const EBAY_MAILER_PACKAGE: EbayPackage = {
  packageType: "PACKAGE_THICK_ENVELOPE",
  weight: { value: EBAY_MAILER_WEIGHT_OZ, unit: "OUNCE" },
  dimensions: { length: 10, width: 6, height: 1, unit: "INCH" },
};

/**
 * The package a raw card ships in at this price: it follows the shipping
 * slot. Under $20 the letter weighs `cardWeightOz` (the collector's setting;
 * anything that is not a whole 1–3 reads as the default); $20 and up is the
 * 6 oz mailer.
 *
 * NEO-773 (Jason, 2026-12-09): "we need to set the weight to 3oz on thick
 * patch cards. Anything that has a thickness > 20pt", and on the seller's card
 * weight: "max of the two". So under $20 a card whose thickness is more than
 * `EBAY_THICK_CARD_OVER_PT` weighs the larger of the valid card weight and
 * `EBAY_MAX_CARD_WEIGHT_OZ`; the $20 and up mailer is unchanged. The thickness
 * is the card's own value only, never a set or product name.
 */
export function ebayPackageFor(
  priceCents: number,
  cardWeightOz: number = EBAY_DEFAULT_CARD_WEIGHT_OZ,
  thicknessPt?: number,
): EbayPackage {
  if (fulfillmentSlotFor(priceCents) === "twentyPlus") return EBAY_MAILER_PACKAGE;
  const cardWeight = isValidCardWeightOz(cardWeightOz) ? cardWeightOz : EBAY_DEFAULT_CARD_WEIGHT_OZ;
  const thickWeight = thicknessPt !== undefined && thicknessPt > EBAY_THICK_CARD_OVER_PT ? EBAY_MAX_CARD_WEIGHT_OZ : 0;
  return ebayEnvelopePackage(Math.max(cardWeight, thickWeight));
}

export interface NarrowReturnPolicy {
  id: string;
  name: string;
  summary: string;
}

export function readReturnPolicies(body: unknown): NarrowReturnPolicy[] {
  const list = isRecord(body) && Array.isArray(body.returnPolicies) ? body.returnPolicies : [];
  const out: NarrowReturnPolicy[] = [];
  for (const p of list.slice(0, 200)) {
    if (!isRecord(p) || typeof p.returnPolicyId !== "string" || typeof p.name !== "string") continue;
    let summary = "No returns";
    if (p.returnsAccepted === true) {
      const period = isRecord(p.returnPeriod) ? p.returnPeriod : {};
      const days = typeof period.value === "number" && period.unit === "DAY" ? `${period.value} days` : "Returns accepted";
      const payer = p.returnShippingCostPayer === "SELLER" ? "you pay return shipping" : "buyer pays return shipping";
      summary = `${days}, ${payer}`;
    }
    out.push({ id: p.returnPolicyId.slice(0, 64), name: p.name.slice(0, 64), summary });
  }
  return out;
}

export function readPaymentPolicies(body: unknown): Array<{ id: string; name: string }> {
  const list = isRecord(body) && Array.isArray(body.paymentPolicies) ? body.paymentPolicies : [];
  const out: Array<{ id: string; name: string }> = [];
  for (const p of list.slice(0, 200)) {
    if (!isRecord(p) || typeof p.paymentPolicyId !== "string" || typeof p.name !== "string") continue;
    out.push({ id: p.paymentPolicyId.slice(0, 64), name: p.name.slice(0, 64) });
  }
  return out;
}

// ── Orders ──────────────────────────────────────────────────────────────────

export interface EbayOrderLine {
  /** eBay legacy item id: the listing id NB's link row holds. */
  legacyItemId: string;
  sku: string | null;
  quantity: number;
  /** Per unit, cents: lineItemCost / quantity, rounded. */
  unitPriceCents: number;
  /**
   * NEO-520 — the line's own title as eBay sent it (`lineItems[].title`),
   * bounded by `ebayLineTitle`; null when absent or unreadable. Parsed only
   * to order the Pick List (NEO-590); never matched or written to an NB row.
   */
  title: string | null;
}

export interface EbayProjectedOrder {
  orderId: string;
  /** What the seller sees (eBay shows the order id). */
  orderNo: string;
  orderDate: number;
  lastModified: number;
  /** NB's status word for the Sales screen (see `ebayOrderStatus`). */
  status: string;
  disposition: "sale" | "cancelled" | "unknown";
  totals: {
    subtotalCents?: number;
    shippingCents?: number;
    feesCents?: number;
    totalCents?: number;
    /**
     * NEO-903 — refunds eBay reports as done: `paymentSummary.refunds[]`
     * entries whose `refundStatus` is REFUNDED, plus line-level refunds whose
     * `refundId` is not already in that list. Omitted when none count. The
     * total above is eBay's own and is never lowered by it (prod verified).
     */
    refundedCents?: number;
  };
  lines: EbayOrderLine[];
  /**
   * NEO-520 — order lines NB could not read and dropped: not an object, no
   * usable `legacyItemId`, quantity or line cost, or past
   * `EBAY_ORDER_MAX_LINES`. The poll notes them; they are never stored.
   */
  unreadableLines: number;
  /**
   * NEO-810 — how many `fulfillmentHrefs` eBay lists on the order (one per
   * shipping fulfilment; only the count is kept, never the URLs). The poll
   * reads `shipping_fulfillment` only when this is above the order's stored
   * shipments.
   */
  fulfillmentHrefCount: number;
}

/** The most `fulfillmentHrefs` entries counted on one order. */
const EBAY_FULFILLMENT_HREFS_MAX = 100;

/**
 * NEO-810 — `GET .../order/{id}/shipping_fulfillment` narrowed to NB's
 * shipments: per fulfilment `shipmentTrackingNumber`, `shippingCarrierCode`
 * (case-folded usps/ups/fedex/dhl, any other code `other`, none = no
 * carrier) and `shippedDate`. Read defensively: a missing or unreadable field
 * drops that fulfilment or that field, never throws; a number that is not
 * 8-40 letters and digits drops the fulfilment. At most `SALE_SHIPMENTS_MAX`;
 * none readable is `undefined`.
 */
export function readEbayShippingFulfillments(body: unknown): SaleShipment[] | undefined {
  const list = isRecord(body) && Array.isArray(body.fulfillments) ? body.fulfillments : [];
  const out: SaleShipment[] = [];
  for (const f of list.slice(0, 50)) {
    if (!isRecord(f)) continue;
    const trackingNumber = readTrackingNumber(f.shipmentTrackingNumber);
    if (trackingNumber === null) continue;
    const carrier = carrierFromCode(f.shippingCarrierCode);
    const shippedAt = parseIsoMs(f.shippedDate);
    out.push({
      trackingNumber,
      ...(carrier !== null ? { carrier } : {}),
      ...(shippedAt !== null ? { shippedAt } : {}),
    });
  }
  return boundShipments(out);
}

/** An order holds at most this many lines NB will read. */
export const EBAY_ORDER_MAX_LINES = 200;

/**
 * NEO-520 — the longest line title NB stores (eBay's own limit is 80). A
 * longer one is dropped, never cut: a cut title could name a different card.
 * The same bound guards the stored `listed.title` (`listingSales.storedListed`).
 */
export const LISTED_TITLE_MAX = 200;

/**
 * NEO-520 — one order line's title, or null: trimmed, refused when it holds a
 * control or invisible format character (`bscListedText`'s rule, shared with
 * the BSC description), dropped when longer than `LISTED_TITLE_MAX`.
 */
export function ebayLineTitle(value: unknown): string | null {
  return bscListedText(value, LISTED_TITLE_MAX);
}

/**
 * Whether an order lowers NB's copies. `cancelState` CANCELED or a full
 * refund → cancelled (lowers nothing); `orderPaymentStatus` PAID (or a
 * partial refund: the sale stands) → sale; anything else (PENDING, FAILED)
 * → unknown, so a later poll decides.
 */
export function ebayOrderDisposition(order: {
  cancelState?: string;
  paymentStatus?: string;
}): "sale" | "cancelled" | "unknown" {
  if (order.cancelState === "CANCELED") return "cancelled";
  if (order.paymentStatus === "FULLY_REFUNDED") return "cancelled";
  if (order.paymentStatus === "PAID" || order.paymentStatus === "PARTIALLY_REFUNDED") return "sale";
  return "unknown";
}

/** The order statuses NB stores for eBay (the web maps each to its own words). */
export const EBAY_ORDER_STATUSES = [
  "NOT_STARTED",
  "IN_PROGRESS",
  "FULFILLED",
  "PAID",
  "PENDING",
  "FAILED",
  "FULLY_REFUNDED",
  "PARTIALLY_REFUNDED",
  /** NEO-903: partly refunded and the label is bought (fulfillment FULFILLED). */
  "PARTIALLY_REFUNDED_FULFILLED",
  "CANCELED",
] as const;
export type EbayOrderStatus = (typeof EBAY_ORDER_STATUSES)[number];

const FULFILLMENT_STATUSES: ReadonlySet<string> = new Set(["NOT_STARTED", "IN_PROGRESS", "FULFILLED"]);

/**
 * The status stored on the sale row: always one of `EBAY_ORDER_STATUSES`,
 * chosen so the Sales screen says what matters most. A cancelled order says
 * CANCELED (a cancellation still being decided is not one yet); then a full
 * or partial refund, or a payment not through (PENDING, FAILED); then the
 * fulfillment status (NOT_STARTED, IN_PROGRESS, FULFILLED); then PAID. An
 * order NB cannot read the state of says PENDING.
 */
export function ebayOrderStatus(order: {
  cancelState?: string;
  paymentStatus?: string;
  fulfillmentStatus?: string;
}): EbayOrderStatus {
  if (order.cancelState === "CANCELED") return "CANCELED";
  // NEO-903: a partly refunded order that has shipped says so (the refund no
  // longer hides the fulfillment). Any other partial refund keeps its own word.
  if (order.paymentStatus === "PARTIALLY_REFUNDED" && order.fulfillmentStatus === "FULFILLED") {
    return "PARTIALLY_REFUNDED_FULFILLED";
  }
  switch (order.paymentStatus) {
    case "FULLY_REFUNDED":
    case "PARTIALLY_REFUNDED":
    case "PENDING":
    case "FAILED":
      return order.paymentStatus;
    default:
      break;
  }
  if (order.fulfillmentStatus && FULFILLMENT_STATUSES.has(order.fulfillmentStatus)) {
    return order.fulfillmentStatus as EbayOrderStatus;
  }
  return order.paymentStatus === "PAID" ? "PAID" : "PENDING";
}

/**
 * The disposition of a STORED eBay status (`ebayOrderStatus`'s word): what
 * the sale-apply step reads back off the row. CANCELED and FULLY_REFUNDED
 * lower nothing; PENDING and FAILED wait for a later poll; every other word
 * is a paid order (fulfillment states are only reported once payment is
 * through, and a partial refund leaves the sale standing).
 */
export function ebayStatusDisposition(status: string): "sale" | "cancelled" | "unknown" {
  switch (status) {
    case "CANCELED":
    case "FULLY_REFUNDED":
      return "cancelled";
    case "NOT_STARTED":
    case "IN_PROGRESS":
    case "FULFILLED":
    case "PAID":
    case "PARTIALLY_REFUNDED":
    case "PARTIALLY_REFUNDED_FULFILLED":
      return "sale";
    default:
      return "unknown";
  }
}

/** eBay statuses after which NB stops re-reading the order on its own. */
export function isFinalEbayStatus(status: string): boolean {
  return (
    status === "FULFILLED" ||
    status === "PARTIALLY_REFUNDED_FULFILLED" ||
    status === "CANCELED" ||
    status === "FULLY_REFUNDED"
  );
}

/** The most refund entries read on one order (order level and per line). */
const EBAY_REFUNDS_MAX = 100;

/**
 * NEO-903 — the cents eBay reports refunded on an order: order-level
 * `paymentSummary.refunds[]` entries with `refundStatus` REFUNDED, plus
 * `lineItems[].refunds[]` entries (no status of their own) whose `refundId` is
 * not already among the order-level ones. PENDING and FAILED never count, and
 * an entry with no readable amount is skipped. Undefined when nothing counts.
 */
function refundedCentsOf(
  raw: Record<string, unknown>,
  rawLines: unknown[],
  amount: (a: unknown) => number | undefined,
): number | undefined {
  const summary = isRecord(raw.paymentSummary) ? raw.paymentSummary : {};
  const orderRefunds = Array.isArray(summary.refunds) ? summary.refunds.slice(0, EBAY_REFUNDS_MAX) : [];
  const orderIds = new Set<string>();
  let sum = 0;
  let counted = 0;
  for (const refund of orderRefunds) {
    if (!isRecord(refund)) continue;
    if (typeof refund.refundId === "string") orderIds.add(refund.refundId);
    if (refund.refundStatus !== "REFUNDED") continue;
    const cents = amount(refund.amount);
    if (cents === undefined) continue;
    sum += cents;
    counted += 1;
  }
  for (const line of rawLines.slice(0, EBAY_ORDER_MAX_LINES)) {
    if (!isRecord(line) || !Array.isArray(line.refunds)) continue;
    for (const refund of line.refunds.slice(0, EBAY_REFUNDS_MAX)) {
      if (!isRecord(refund)) continue;
      if (typeof refund.refundId === "string" && orderIds.has(refund.refundId)) continue;
      const cents = amount(refund.amount);
      if (cents === undefined) continue;
      sum += cents;
      counted += 1;
    }
  }
  return counted > 0 ? sum : undefined;
}

function parseIsoMs(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Projects one Fulfillment `Order` to what NB stores. NO buyer data: the
 * buyer, the ship-to (`fulfillmentStartInstructions`) and checkout notes are
 * never read. Of each line only the item id, SKU, quantity, cost and (NEO-520)
 * title are read. Null for an order NB cannot read (no id or date).
 */
export function projectEbayOrder(raw: unknown): EbayProjectedOrder | null {
  if (!isRecord(raw)) return null;
  const orderId = typeof raw.orderId === "string" && raw.orderId.length > 0 && raw.orderId.length <= 64 ? raw.orderId : null;
  const orderDate = parseIsoMs(raw.creationDate);
  if (!orderId || orderDate === null) return null;
  const lastModified = parseIsoMs(raw.lastModifiedDate) ?? orderDate;
  const cancel = isRecord(raw.cancelStatus) ? raw.cancelStatus : {};
  const statusFacts = {
    cancelState: typeof cancel.cancelState === "string" ? cancel.cancelState.slice(0, 40) : undefined,
    paymentStatus: typeof raw.orderPaymentStatus === "string" ? raw.orderPaymentStatus.slice(0, 40) : undefined,
    fulfillmentStatus: typeof raw.orderFulfillmentStatus === "string" ? raw.orderFulfillmentStatus.slice(0, 40) : undefined,
  };
  const pricing = isRecord(raw.pricingSummary) ? raw.pricingSummary : {};
  const amount = (a: unknown): number | undefined => {
    if (!isRecord(a)) return undefined;
    const cents = ebayValueToCents(a.value);
    return cents === null ? undefined : cents;
  };
  const totals: EbayProjectedOrder["totals"] = {};
  const subtotal = amount(pricing.priceSubtotal);
  const shipping = amount(pricing.deliveryCost);
  const total = amount(pricing.total);
  const fees = amount(raw.totalMarketplaceFee);
  if (subtotal !== undefined) totals.subtotalCents = subtotal;
  if (shipping !== undefined) totals.shippingCents = shipping;
  if (fees !== undefined) totals.feesCents = fees;
  if (total !== undefined) totals.totalCents = total;
  const rawLines = Array.isArray(raw.lineItems) ? raw.lineItems : [];
  const refunded = refundedCentsOf(raw, rawLines, amount);
  if (refunded !== undefined) totals.refundedCents = refunded;
  const lines: EbayOrderLine[] = [];
  let unreadableLines = Math.max(0, rawLines.length - EBAY_ORDER_MAX_LINES);
  for (const line of rawLines.slice(0, EBAY_ORDER_MAX_LINES)) {
    if (!isRecord(line)) {
      unreadableLines += 1;
      continue;
    }
    const legacyItemId = typeof line.legacyItemId === "string" && line.legacyItemId.length <= 40 ? line.legacyItemId : null;
    const quantity = typeof line.quantity === "number" && Number.isInteger(line.quantity) ? line.quantity : null;
    const cost = isRecord(line.lineItemCost) ? ebayValueToCents(line.lineItemCost.value) : null;
    if (!legacyItemId || quantity === null || quantity < 1 || cost === null) {
      unreadableLines += 1;
      continue;
    }
    const sku = typeof line.sku === "string" && line.sku.length <= EBAY_SKU_MAX ? line.sku : null;
    lines.push({ legacyItemId, sku, quantity, unitPriceCents: Math.round(cost / quantity), title: ebayLineTitle(line.title) });
  }
  return {
    orderId,
    orderNo: orderId,
    orderDate,
    lastModified,
    status: ebayOrderStatus(statusFacts),
    disposition: ebayOrderDisposition(statusFacts),
    totals,
    lines,
    unreadableLines,
    fulfillmentHrefCount: Array.isArray(raw.fulfillmentHrefs)
      ? raw.fulfillmentHrefs.slice(0, EBAY_FULFILLMENT_HREFS_MAX).filter((h) => typeof h === "string").length
      : 0,
  };
}

/** `getOrders` filter for orders modified at or after `sinceMs` (ISO 8601, UTC). */
export function ordersModifiedSinceFilter(sinceMs: number): string {
  return `lastmodifieddate:[${new Date(sinceMs).toISOString()}..]`;
}

// ── Misc ────────────────────────────────────────────────────────────────────

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A US ZIP (5 or ZIP+4). */
export function isUsPostalCode(value: string): boolean {
  return /^\d{5}(-\d{4})?$/.test(value.trim());
}

/** A two-letter US state or territory code. */
export function isUsStateCode(value: string): boolean {
  return /^[A-Za-z]{2}$/.test(value.trim());
}

// ── Settings completeness ───────────────────────────────────────────────────

export type EbaySetupItem = "location" | "shippingUnder20" | "shipping20Plus" | "payment" | "returns";

/** What the collector's eBay settings still lack before anything may list (in page order). */
export function ebaySetupMissing(
  settings: {
    fulfillmentPolicyUnder20Id?: string;
    fulfillmentPolicy20PlusId?: string;
    paymentPolicyId?: string;
    returnPolicyId?: string;
    merchantLocationKey?: string;
    location?: unknown;
  } | null,
): EbaySetupItem[] {
  const missing: EbaySetupItem[] = [];
  // Ships from comes first: Set me up's calculated policies need the ZIP.
  if (!settings?.location || !settings.merchantLocationKey) missing.push("location");
  if (!settings?.fulfillmentPolicyUnder20Id) missing.push("shippingUnder20");
  if (!settings?.fulfillmentPolicy20PlusId) missing.push("shipping20Plus");
  if (!settings?.paymentPolicyId) missing.push("payment");
  if (!settings?.returnPolicyId) missing.push("returns");
  return missing;
}

/** The inventory location key NB creates on a collector's eBay account (≤36 chars, eBay's cap). */
export const EBAY_MERCHANT_LOCATION_KEY = "neonbinder-main";
