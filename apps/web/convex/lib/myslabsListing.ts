/**
 * NEO-749 — MySlabs listing rules, pure and env-free (no db, no fetch), so the
 * drain and the adapter read the same rules and a unit test can pin them
 * without Convex. The port of `lib/ebayListing` for a platform that lists
 * one slab per (card, condition) or per (card, graded copy).
 *
 * MySlabs is a slab-level platform: NB makes ONE live listing per key on the
 * collector's own account, keyed by a SKU NB owns (`external_id`,
 * `NB3-<owner>-<cardId>-<listingKey>`). Identical uncertified copies still list one at
 * a time (Jason, NEO-749): the key is the listing, the copy count only says
 * whether to list at all. Nothing here reads a marketplace value to decide NB
 * behaviour; MySlabs answers are narrowed to the few fields NB needs
 * (`adapters/myslabsSeller`) and otherwise ignored (product invariant 4).
 *
 * Shapes are from MySlabs' published API v2 OpenAPI document and the capture
 * of 2026-12-07 (`services/fake-bsc/CONTRACT.md`, "Fake MySlabs"). Where a
 * detail is NOT confirmed the code says so beside it.
 */
import type { Id } from "../_generated/dataModel";
import type { NbCondition } from "./bscConditions";
import { compareCopiesOldestFirst, type AgedCopy } from "./listingCopyOrder";
import { keeperOfCardListing, stackedDetailOf } from "./distinctCopies";
import { descriptionAsHtml } from "./listingDescriptionHtml";
import { canLendPhoto, pickPhotoCopy } from "./listingPhotoLender";
import { hasListingCondition } from "./listingReadiness";
import type { myslabsConditionValidator, myslabsListingTargetValidator } from "../schema";

// ── Constants ───────────────────────────────────────────────────────────────

/** MySlabs' title cap (`SlabObject.title` maxLength 150). */
export const MYSLABS_TITLE_MAX = 150;
/** Our own cap for the description (MySlabs publishes none; the eBay one is used). */
export const MYSLABS_DESCRIPTION_MAX = 4000;
/** `external_id` maxLength 255. */
export const MYSLABS_SKU_MAX = 255;
/** `slab_image_*` maxLength 200. */
export const MYSLABS_IMAGE_URL_MAX = 200;
export const MYSLABS_SKU_PREFIX = "NB3";
/** A 429 that names no wait (or none NB can read) is waited out this long. */
export const MYSLABS_DEFAULT_THROTTLE_MS = 15 * 60 * 1000;
/** No wait MySlabs names is believed past this (an unreadable huge number must not park the owner for good). */
export const MYSLABS_MAX_THROTTLE_MS = 24 * 60 * 60 * 1000;
/** Slabs one MySlabs list page is asked for. */
export const MYSLABS_PAGE_COUNT = 50;

// ── Conditions ──────────────────────────────────────────────────────────────

export type MyslabsConditionCode = typeof myslabsConditionValidator.type;
export const MYSLABS_CONDITION_CODES: readonly MyslabsConditionCode[] = ["A", "B", "C", "D", "E"];

/** Jason (J1): Mint/NM→A, EX→B, VG→C, Good→D, Poor→E. */
const CODE_OF: Record<NbCondition, MyslabsConditionCode> = {
  Mint: "A",
  "Near Mint": "A",
  Excellent: "B",
  "Very Good": "C",
  Good: "D",
  Poor: "E",
};

export function myslabsConditionOf(condition: NbCondition): MyslabsConditionCode {
  return CODE_OF[condition];
}

/** Every NB condition that folds into `code` (what a sale may lower). */
export function nbConditionsOfMyslabsCode(code: string): NbCondition[] {
  return (Object.entries(CODE_OF) as Array<[NbCondition, MyslabsConditionCode]>)
    .filter(([, c]) => c === code)
    .map(([condition]) => condition);
}

/** The wire condition (`CardCondition` enum): `MYSLABS_A` … `MYSLABS_E`. */
export function myslabsWireCondition(code: MyslabsConditionCode): string {
  return `MYSLABS_${code}`;
}

// ── Graders ─────────────────────────────────────────────────────────────────

export type MyslabsGrader = "PSA" | "BGS" | "SGC" | "CGC" | "TAG";

/**
 * NB's grader → MySlabs' `card_type` (PSA, BECKETT, SGC, CGC, BVG, CSG,
 * OTHER). Jason (default taken): BGS→BECKETT. TAG is not in MySlabs' list, so
 * it goes up as OTHER (Jason, 2026-12-08, NEO-761: "yes").
 */
export function myslabsGraderWire(grader: MyslabsGrader): string {
  switch (grader) {
    case "PSA":
      return "PSA";
    case "BGS":
      return "BECKETT";
    case "SGC":
      return "SGC";
    case "CGC":
      return "CGC";
    case "TAG":
      return "OTHER";
  }
}

/**
 * A grade MySlabs takes (`grade`: a number from 1 to 10, e.g. 6.5, 3, 10) as
 * that number, or null for anything else (a stored "Authentic", "9+", "").
 * At most two decimals.
 */
export function myslabsGradeNumber(grade: string): number | null {
  const text = grade.trim();
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 && n <= 10 ? n : null;
}

// ── Category and year ───────────────────────────────────────────────────────

const CATEGORY_OF_SPORT: Readonly<Record<string, string>> = {
  baseball: "BASEBALL",
  basketball: "BASKETBALL",
  football: "FOOTBALL",
  hockey: "HOCKEY",
  soccer: "SOCCER",
};

/** MySlabs' `category` from NB's sport name, case-folded; anything else is OTHER. */
export function myslabsCategoryOf(sport: string | undefined): string {
  return CATEGORY_OF_SPORT[(sport ?? "").trim().toLowerCase()] ?? "OTHER";
}

/** The slab's `year`: the first four digits of the season ("1988", "2021-22" → 2021), within MySlabs' 1900-2100; else null. */
export function myslabsYearOf(season: string | undefined): number | null {
  const m = /\d{4}/.exec(season ?? "");
  if (!m) return null;
  const year = Number(m[0]);
  return year >= 1900 && year <= 2100 ? year : null;
}

// ── Listing keys and SKU ────────────────────────────────────────────────────

export type MyslabsListingTarget = typeof myslabsListingTargetValidator.type;

/** What a SKU, a listing key or a cert may be made of (no separator or space surprises). */
const SAFE = /^[A-Za-z0-9._-]+$/;

/**
 * `R-<A..E>` for a raw card, `G-<grader>-<grade>[-<cert>]` for a graded one.
 * The grade is written as the number (9.50 and 9.5 are one key). Null when the
 * target cannot be keyed: a cert outside the safe charset is never mangled.
 */
export function myslabsListingKey(target: MyslabsListingTarget): string | null {
  if (target.kind === "raw") return `R-${target.condition}`;
  const grade = myslabsGradeNumber(target.grade);
  if (grade === null) return null;
  if (target.cert !== undefined && !SAFE.test(target.cert)) return null;
  return `G-${target.grader}-${grade}${target.cert !== undefined ? `-${target.cert}` : ""}`;
}

/** The owner's part of a SKU: hex characters taken from the owner id's sha256. */
export const MYSLABS_SKU_OWNER_LENGTH = 8;
const SKU_OWNER_PART = /^[0-9a-f]{8}$/;

/**
 * The first 8 hex characters of sha256(owner id). One MySlabs API key is one
 * seller account whoever pastes it, so two NB owners can share an account; the
 * SKU names its owner so one owner's look for its own SKU (the crash-recovery
 * scan) and one owner's sale routing never meet another owner's slab.
 */
export async function myslabsSkuOwnerPart(ownerId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ownerId));
  return Array.from(new Uint8Array(digest).subarray(0, MYSLABS_SKU_OWNER_LENGTH / 2), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** `NB3-<owner>-<cardId>-<listingKey>` (the slab's `external_id`), or null when unsafe or over 255. */
export function buildMyslabsSku(
  ownerPart: string,
  cardId: Id<"cardChecklist"> | string,
  listingKey: string,
): string | null {
  if (!SKU_OWNER_PART.test(ownerPart)) return null;
  const sku = `${MYSLABS_SKU_PREFIX}-${ownerPart}-${cardId}-${listingKey}`;
  if (sku.length > MYSLABS_SKU_MAX || !SAFE.test(sku)) return null;
  return sku;
}

// ── Fold copies into listings ───────────────────────────────────────────────

/** A copy as the MySlabs fold reads it (the drain's `variantCopiesPage` row). */
export interface MyslabsListingCopy extends AgedCopy {
  copyId: Id<"collectionCopies">;
  homeId: Id<"collectionContainers">;
  cardId: Id<"cardChecklist">;
  /** Its home is a LISTED box (`listingOutbox.listsOnMarketplaces`). */
  homeIsBox: boolean;
  graded: boolean;
  grading?: { grader: MyslabsGrader; grade: string; cert?: string };
  quantity: number;
  condition?: NbCondition;
  minPriceCents?: number;
  hasPhotos: boolean;
  /** NEO-979: its own item (`distinctCopies.isDistinctCopy`), so its own slab. */
  distinct?: boolean;
  /** NEO-979: a distinct copy of a card with a print run of 1. */
  oneOfOne?: boolean;
  serialNumber?: string;
  listingLabel?: string;
}

/** What `assignMyslabsKeys` reads of a link row. */
export interface MyslabsKeyLink {
  status: string;
  /** The distinct copy the slab belongs to, once NB has said so. */
  copyId: string | null;
  /** The copy whose photos the slab was sent with, when NB knows. */
  photoCopyId?: string | null;
}

/**
 * NEO-979 — hands each card's existing raw slab (`R-<A..E>`, one for every copy
 * until this ticket) on (`keeperOfCardListing`): its owner copy takes that key,
 * and ordinary copies it no longer stands for take `R-<A..E>-S`. A slab sold and
 * waiting for payment, or half made, is handed on too. Changes the targets in place.
 */
export function assignMyslabsKeys(input: {
  skuOwnerPart: string;
  targets: MyslabsTarget[];
  linkOf: (sku: string) => MyslabsKeyLink | null;
  copies: readonly MyslabsListingCopy[];
}): void {
  const copyById = new Map(input.copies.map((c) => [c.copyId as string, c]));
  const byKey = new Map<string, { cardId: Id<"cardChecklist">; cardKey: string; targets: MyslabsTarget[] }>();
  for (const t of input.targets) {
    const cardKey = t.target.kind === "raw" ? myslabsListingKey(t.target) : null;
    if (cardKey === null) continue;
    const group = byKey.get(`${t.cardId}|${cardKey}`);
    if (group) group.targets.push(t);
    else byKey.set(`${t.cardId}|${cardKey}`, { cardId: t.cardId, cardKey, targets: [t] });
  }
  const isOut = (link: MyslabsKeyLink | null): boolean =>
    link !== null && (link.status === "live" || link.status === "pending" || link.status === "posting");
  const rekey = (t: MyslabsTarget, listingKey: string) => {
    const sku = buildMyslabsSku(input.skuOwnerPart, t.cardId, listingKey);
    if (sku === null) return;
    t.listingKey = listingKey;
    t.sku = sku;
  };
  for (const { cardId, cardKey, targets } of byKey.values()) {
    const cardSku = buildMyslabsSku(input.skuOwnerPart, cardId, cardKey);
    const link = cardSku === null ? null : input.linkOf(cardSku);
    if (link === null) continue;
    const shared = targets.find((t) => t.copy === undefined);
    const own = targets.filter((t) => t.copy !== undefined);
    const keeper = keeperOfCardListing({
      ownerCopyId: link.copyId,
      out: isOut(link),
      hasShared: shared !== undefined,
      // A photo of their own, or (NEO-973) a slab that shows none of the distinct copies:
      // one sent with a borrowed photo is the ordinary copies' still.
      sharedHasPhotos:
        shared !== undefined &&
        shared.photoCopyId !== null &&
        (copyById.get(shared.photoCopyId)?.homeIsBox !== false ||
          (link.photoCopyId != null && !own.some((t) => t.copy?.copyId === link.photoCopyId))),
      distinct: own.filter((t) => !isOut(input.linkOf(t.sku))).flatMap((t) => copyById.get(t.copy!.copyId) ?? []),
    });
    if (shared && keeper.sharedMoves) rekey(shared, `${cardKey}-S`);
    const heir = own.find((t) => t.copy?.copyId === keeper.copyId);
    if (heir) rekey(heir, cardKey);
  }
}

/**
 * Why a target is not listed. NB's own: NB cannot list the card at all, so the
 * drain withdraws a live slab of it (NEO-973). `noPrice` and `belowMinimum`
 * are NB's own decisions not to list a card (MySlabs never takes the common
 * price): neither is reported card by card, and `belowMinimum` is counted.
 */
export type MyslabsTargetHold = "noPrice" | "belowMinimum" | "noPhoto";

/** One listing's worth of NB stock: a key, whether any copy stands behind it, and its price. */
export interface MyslabsTarget {
  cardId: Id<"cardChecklist">;
  listingKey: string;
  target: MyslabsListingTarget;
  sku: string;
  /** Copies behind the key (summed). The listing is one slab whatever this is. */
  count: number;
  /**
   * The highest OWN price among the copies, raw or graded alike: a slab never
   * takes the common price (Jason, Q1). Null = none (held `noPrice`, never reported).
   */
  priceCents: number | null;
  /**
   * The oldest copy folded in that has photos: they are the listing's. With
   * none, a raw target takes the oldest lender's (`listingPhotoLender`,
   * NEO-973); else null.
   */
  photoCopyId: Id<"collectionCopies"> | null;
  /** NEO-979: the one distinct copy this slab is for, and what its title adds. Absent on a shared one. */
  copy?: { copyId: Id<"collectionCopies">; serialNumber?: string; listingLabel?: string };
  held?: MyslabsTargetHold;
}

/**
 * Why the drain held a copy or card back with a reason the Sync status tab
 * names. `noPrice` is no longer produced for MySlabs (NEO-803: a card with no
 * price of its own is a common NB does not send, not an error); kept so stored
 * records still validate. `graderNotTaken`: no longer produced (TAG now lists as OTHER, NEO-761); kept for stored records.
 * `noCondition` also covers a graded copy whose grade is not a number MySlabs
 * takes and one whose cert cannot be written into a SKU. `missingAspect`
 * (detail "Year") and `titleTooLong` are decided later, with the card's facts.
 */
export type MyslabsHoldReason =
  | "noCondition"
  | "noPrice"
  | "noPhoto"
  | "graderNotTaken"
  | "missingAspect"
  | "titleTooLong"
  | "sharedTitle"
  | "rejected"
  | "mayBeListed";

export interface MyslabsHold {
  cardId: Id<"cardChecklist">;
  reason: MyslabsHoldReason;
  /** NB-written. */
  detail?: string;
  /** The key held back, when one is known. */
  listingKey?: string;
  /** NEO-979: the distinct copy a `sharedTitle` or (NEO-973) `noPhoto` hold is about. */
  copyId?: Id<"collectionCopies">;
}

/**
 * Folds the owner's copies of one variant into MySlabs targets: copies in
 * LISTED boxes only, grouped per (card, raw condition letter) or per (card,
 * grader, grade, cert). A group is held back when it has no price of its own
 * (`noPrice`; a slab never takes the common price), a price under the owner's
 * minimum (`belowMinimum`, counted once per card), or no photo (`noPhoto`).
 * NEO-973: a raw group with none borrows from a raw copy of the card outside
 * the listed boxes in the exact condition of one of its boxed copies; a slab
 * never borrows, nor does a distinct copy (NEO-979), whose key is its own.
 * Held targets come back too (`targets`), so the drain can tell them from a
 * count at zero (a held `posting` slab waits); `ready` is what may be sent. A
 * `noPrice` target produces no entry in `holds`: it is NB's decision not to
 * list a common, never reported card by card (NEO-803, NEO-762).
 */
export function foldMyslabsTargets(input: {
  /** `myslabsSkuOwnerPart(ownerId)`: the owner's part of every SKU. */
  skuOwnerPart: string;
  copies: readonly MyslabsListingCopy[];
  minimumCents: number;
}): { targets: MyslabsTarget[]; ready: MyslabsTarget[]; holds: MyslabsHold[]; belowMinimum: number } {
  const holds: MyslabsHold[] = [];
  const holdKeys = new Set<string>();
  const hold = (h: MyslabsHold) => {
    const key = `${h.cardId}|${h.reason}|${h.listingKey ?? ""}`;
    if (holdKeys.has(key)) return;
    holdKeys.add(key);
    holds.push(h);
  };
  const groups = new Map<
    string,
    { cardId: Id<"cardChecklist">; listingKey: string; target: MyslabsListingTarget; sku: string; copies: MyslabsListingCopy[] }
  >();
  // NEO-973: raw copies outside the listed boxes, by the same key: photos only.
  // A raw key never equals a graded one, so no slab finds a lender.
  const lenders = new Map<string, MyslabsListingCopy[]>();
  for (const copy of input.copies) {
    if (!copy.homeIsBox) {
      if (!canLendPhoto(copy)) continue;
      const lentKey = myslabsListingKey({ kind: "raw", condition: myslabsConditionOf(copy.condition) });
      if (lentKey === null) continue;
      const key = `${copy.cardId}|${lentKey}`;
      const lent = lenders.get(key);
      if (lent) lent.push(copy);
      else lenders.set(key, [copy]);
      continue;
    }
    if (!Number.isInteger(copy.quantity) || copy.quantity < 1) continue;
    let target: MyslabsListingTarget;
    if (copy.graded) {
      const grading = copy.grading;
      if (grading === undefined) {
        hold({ cardId: copy.cardId, reason: "noCondition" });
        continue;
      }
      const grade = myslabsGradeNumber(grading.grade);
      if (grade === null) {
        hold({ cardId: copy.cardId, reason: "noCondition" });
        continue;
      }
      target = {
        kind: "graded",
        grader: grading.grader,
        grade: String(grade),
        ...(grading.cert !== undefined ? { cert: grading.cert } : {}),
      };
    } else {
      if (copy.condition === undefined || !hasListingCondition(copy.condition)) {
        hold({ cardId: copy.cardId, reason: "noCondition" });
        continue;
      }
      target = { kind: "raw", condition: myslabsConditionOf(copy.condition) };
    }
    const cardKey = myslabsListingKey(target);
    // NEO-979: a distinct copy's key names the copy, so it is a group of one.
    const listingKey = cardKey !== null && copy.distinct ? `${cardKey}-${copy.copyId}` : cardKey;
    const sku = listingKey === null ? null : buildMyslabsSku(input.skuOwnerPart, copy.cardId, listingKey);
    if (listingKey === null || sku === null) {
      hold({ cardId: copy.cardId, reason: "noCondition" });
      continue;
    }
    const key = `${copy.cardId}|${listingKey}`;
    const group = groups.get(key);
    if (group) group.copies.push(copy);
    else groups.set(key, { cardId: copy.cardId, listingKey, target, sku, copies: [copy] });
  }

  const targets: MyslabsTarget[] = [];
  const belowCards = new Set<string>();
  for (const { cardId, listingKey, target, sku, copies } of groups.values()) {
    const sorted = [...copies].sort((a, b) => compareCopiesOldestFirst(a, b));
    let count = 0;
    let price: number | null = null;
    for (const c of sorted) {
      count += c.quantity;
      const p = c.minPriceCents ?? null;
      if (p !== null && (price === null || p > price)) price = p;
    }
    const photoCopyId = pickPhotoCopy(sorted, lenders.get(`${cardId}|${listingKey}`));
    const t: MyslabsTarget = { cardId, listingKey, target, sku, count, priceCents: price, photoCopyId };
    if (sorted[0].distinct) {
      const { copyId, serialNumber, listingLabel } = sorted[0];
      t.copy = {
        copyId,
        ...(serialNumber !== undefined ? { serialNumber } : {}),
        ...(listingLabel !== undefined ? { listingLabel } : {}),
      };
    }
    if (price === null) {
      // NB's own decision not to list a common (MySlabs never takes the common
      // price): the target is held, so the drain takes a live slab down
      // (NEO-973), and nothing is reported card by card (NEO-762, NEO-803).
      t.held = "noPrice";
    } else if (price < input.minimumCents) {
      t.held = "belowMinimum";
      belowCards.add(cardId);
    } else if (photoCopyId === null) {
      t.held = "noPhoto";
      hold({ cardId, reason: "noPhoto", listingKey, copyId: t.copy?.copyId });
    }
    // Identical 1/1s folded onto one line: one lists, and the rest are said, not dropped. Said only
    // of a slab that would otherwise go up (NEO-762: NB's own decisions not to list are never per card).
    if (t.copy && t.held === undefined && count > 1) {
      hold({ cardId, reason: "sharedTitle", detail: stackedDetailOf(sorted[0]), listingKey, copyId: t.copy.copyId });
    }
    targets.push(t);
  }
  return { targets, ready: targets.filter((t) => t.held === undefined), holds, belowMinimum: belowCards.size };
}

// ── Money ───────────────────────────────────────────────────────────────────

/** Cents → MySlabs' decimal string ("12.50"). */
export function centsToMyslabsValue(cents: number): string {
  const whole = Math.floor(cents / 100);
  const rest = Math.abs(cents % 100);
  return `${whole}.${rest.toString().padStart(2, "0")}`;
}

/** What MySlabs says a price is (a JSON number, as captured; a decimal string, as the spec's webhook has it) → whole cents, or null. */
export function myslabsValueToCents(value: unknown): number | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0 || value > 99_999_999) return null;
    const cents = Math.round(value * 100);
    return Math.abs(cents / 100 - value) < 1e-6 ? cents : null;
  }
  if (typeof value !== "string") return null;
  const m = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "0").padEnd(2, "0"));
}

// ── Text ────────────────────────────────────────────────────────────────────

export interface MyslabsListingText {
  title: string;
  description: string;
}

export type MyslabsListingTextResult =
  | { ok: true; text: MyslabsListingText }
  | { ok: false; reason: "titleTooLong"; titleLength: number };

/**
 * The slab's text, or why the card can't go up as it is. The port of
 * `ebayListingText` with MySlabs' 150-character cap: NB's stored title exactly
 * (trimmed), never cut (a cut would chop the print run). A graded slab's title
 * ends with its grader and grade ("… PSA 10", Jason Q2), and the whole is
 * within 150 or the card is held back `titleTooLong`. The description is NB's
 * own text (the title when blank), without the grade.
 */
export function myslabsListingText(
  card: { listingTitle: string; listingDescription?: string },
  grading?: { grader: string; grade: string },
): MyslabsListingTextResult {
  const base = card.listingTitle.trim();
  const title = grading === undefined ? base : `${base} ${grading.grader} ${grading.grade}`;
  if (title.length > MYSLABS_TITLE_MAX) return { ok: false, reason: "titleTooLong", titleLength: title.length };
  const described = card.listingDescription?.trim();
  // NEO-773 — as HTML, like eBay's (`descriptionAsHtml`): escaped, line breaks
  // as <br>, the cap counted on what is sent.
  const description = descriptionAsHtml(described && described.length > 0 ? described : base, MYSLABS_DESCRIPTION_MAX);
  return { ok: true, text: { title, description } };
}

// ── Photos ──────────────────────────────────────────────────────────────────

/** The token of a copy photo's R2 key (`copy-photos/<token>/image.jpg`), or null for any other key. */
export function copyPhotoTokenOfKey(key: string): string | null {
  const m = /^copy-photos\/([0-9a-f]{32})\/image\.(?:jpg|webp)$/.exec(key);
  return m ? m[1] : null;
}

// ── The slab body and its fingerprint ───────────────────────────────────────

/** A short stable fingerprint of what NB sent as slab content (FNV-1a, hex). */
export function myslabsFingerprint(value: unknown): string {
  const text = stableJson(value);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0") + text.length.toString(16);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The slab facts NB sends (everything but price, shipping and offers, which `pushed` carries). */
export interface MyslabsSlabContent {
  target: MyslabsListingTarget;
  text: MyslabsListingText;
  category: string;
  year: number;
  /** Photo tokens, front first. */
  photoTokens: readonly string[];
}

/**
 * Fingerprint of the content: title, description, category, year, card_type,
 * grade and the photo tokens (a changed photo re-sends; a changed URL host
 * does not). The condition and the graded key are in the SKU, so a change
 * there is a different slab, never a content change.
 */
export function myslabsContentHash(content: MyslabsSlabContent): string {
  const { target } = content;
  return myslabsFingerprint({
    title: content.text.title,
    description: content.text.description,
    category: content.category,
    year: content.year,
    card_type: target.kind === "graded" ? myslabsGraderWire(target.grader) : null,
    grade: target.kind === "graded" ? myslabsGradeNumber(target.grade) : null,
    photos: content.photoTokens,
  });
}

/**
 * What a PUT of a RAW card sends for `card_type`: nothing. The spec says a PUT
 * needs `card_type`, but MySlabs answered 400 to `card_type: null` on a raw
 * single (capture 1, 2026-12-07) and 200 with the key omitted (capture 2,
 * 2026-12-08). A POST never sends it either; a graded PUT always sends the
 * grader.
 */
export function rawCardPutCardTypeField(): { card_type?: string | null } {
  return {};
}

export interface MyslabsSlabBodyInput extends MyslabsSlabContent {
  sku: string;
  priceCents: number;
  shippingCents: number;
  allowOffer: boolean;
  /** The owner's minimum offer, a whole percent of the price (1-100); read only when offers are on. */
  minimumOfferPercent: number;
  /** MySlabs-fetchable URLs, front first (at most two). */
  imageUrls: readonly string[];
}

/**
 * The `minimum_offer` NB sends with offers on, in whole cents: the owner's
 * percent of the price, rounded DOWN to whole dollars (Jason, 2026-12-09:
 * "Round down to whole dollars"; $999.99 at 70% sends "699.00"). MySlabs
 * refuses every create with `allow_offer` and no `minimum_offer` (400,
 * 2026-12-08), so offers on always send one (Jason, 2026-12-08: "since its
 * required lets set as a percent. Default it to 70%"). Under a dollar it
 * floors to 0, sent as written.
 */
export function myslabsMinimumOfferCents(priceCents: number, percent: number): number {
  return Math.floor((priceCents * percent) / 10_000) * 100;
}

/**
 * The create / full-update body. With offers on, `minimum_offer` is the owner's
 * percent of the price (`myslabsMinimumOfferCents`); with offers off none is
 * sent. Raw: `RAW_CARD_SINGLE` with `condition` `MYSLABS_<letter>`; graded:
 * `SLABBED_CARD` with `card_type` and a numeric `grade`.
 */
export function buildMyslabsSlabBody(input: MyslabsSlabBodyInput, method: "POST" | "PUT"): Record<string, unknown> {
  const { target } = input;
  const body: Record<string, unknown> = {
    title: input.text.title,
    description: input.text.description,
    price: centsToMyslabsValue(input.priceCents),
    shipping_cost: centsToMyslabsValue(input.shippingCents),
    year: input.year,
    category: input.category,
    for_sale: true,
    allow_offer: input.allowOffer,
    external_id: input.sku,
  };
  if (input.allowOffer) {
    body.minimum_offer = centsToMyslabsValue(myslabsMinimumOfferCents(input.priceCents, input.minimumOfferPercent));
  }
  if (target.kind === "graded") {
    body.publish_type = "SLABBED_CARD";
    body.card_type = myslabsGraderWire(target.grader);
    body.grade = myslabsGradeNumber(target.grade);
  } else {
    body.publish_type = "RAW_CARD_SINGLE";
    body.condition = myslabsWireCondition(target.condition);
    if (method === "PUT") Object.assign(body, rawCardPutCardTypeField());
  }
  if (input.imageUrls[0] !== undefined) body.slab_image_1 = input.imageUrls[0];
  if (input.imageUrls[1] !== undefined) body.slab_image_2 = input.imageUrls[1];
  return body;
}

// ── 429 ─────────────────────────────────────────────────────────────────────

/**
 * How long MySlabs asked NB to wait, from a 429 body
 * `{"detail":"Request was throttled. Expected available in N seconds."}`; the
 * default 15 minutes when it names none NB can read; never more than a day.
 */
export function myslabsThrottleWaitMs(body: unknown): number {
  const detail = isPlainObject(body) && typeof body.detail === "string" ? body.detail : "";
  const m = /Expected available in (\d{1,9}) seconds?/i.exec(detail);
  if (!m) return MYSLABS_DEFAULT_THROTTLE_MS;
  const ms = Number(m[1]) * 1000;
  return ms > 0 ? Math.min(ms, MYSLABS_MAX_THROTTLE_MS) : MYSLABS_DEFAULT_THROTTLE_MS;
}
