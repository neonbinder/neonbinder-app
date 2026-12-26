/**
 * NEO-749 — what a MySlabs sale is, in NB's words: pure and env-free, read by
 * the order poll, the webhook check, the apply and the Pick List.
 *
 * MySlabs sells one slab at a time, so a sale is a SLAB: its `marketplaceSales`
 * order id is the slab id, it holds one line, and its status is one of three
 * NB words (`MYSLABS_SALE_STATUS`), never MySlabs' own label (the label
 * decides nothing; the shape of the slab does: `myslabsSlabState`).
 *
 * No buyer or payment field is read anywhere in this path (`MyslabsSlab` does
 * not carry them), so none can be stored.
 */
import type { NbCondition } from "./bscConditions";

/** The words a stored MySlabs sale carries in `marketplaceSales.status`. */
export const MYSLABS_SALE_STATUS = {
  /** A buyer is committed and has not paid: stored, never applied. */
  pending: "PAYMENT_PENDING",
  /** The buyer paid (`sold_date` is set): applied exactly once. */
  paid: "PAID",
  /** The buyer did not pay: the slab is for sale again; nothing was lowered. */
  nonPayment: "NON_PAYMENT",
} as const;

export type MyslabsSaleStatus = (typeof MYSLABS_SALE_STATUS)[keyof typeof MYSLABS_SALE_STATUS];

/** Whether a stored MySlabs order lowers NB's copies. A word NB does not know lowers nothing. */
export function myslabsStatusDisposition(status: string): "sale" | "cancelled" | "unknown" {
  if (status === MYSLABS_SALE_STATUS.paid) return "sale";
  if (status === MYSLABS_SALE_STATUS.nonPayment) return "cancelled";
  return "unknown";
}

/**
 * Statuses the poll never re-reads on their own: a paid sale is settled, and a
 * non-payment is back for sale (a new sale of the slab arrives as a new event
 * or as a sold-list entry, which the poll reads whatever is stored).
 */
export function isFinalMyslabsStatus(status: string): boolean {
  return status === MYSLABS_SALE_STATUS.paid || status === MYSLABS_SALE_STATUS.nonPayment;
}

/**
 * Where a slab is in a sale, read from its own fields (never its label):
 * paid (`sold_date` set), pending (sold with no payment yet), for sale, or
 * anything else (a draft, not for sale: no sale to read).
 */
export type MyslabsSlabState = "paid" | "pending" | "forSale" | "other";

export function myslabsSlabState(slab: { sold: boolean; forSale: boolean; soldDate: string | null }): MyslabsSlabState {
  if (slab.soldDate !== null) return "paid";
  if (slab.sold) return "pending";
  if (slab.forSale) return "forSale";
  return "other";
}

/** `sold_date` (ISO 8601) → ms, or null when absent or unreadable. */
export function myslabsSoldDateMs(soldDate: string | null): number | null {
  if (soldDate === null) return null;
  const ms = Date.parse(soldDate);
  return Number.isFinite(ms) ? ms : null;
}

// ── NB's SKU, read back ─────────────────────────────────────────────────────

/** `NB3-<owner>-<cardId>-<listingKey>` (`lib/myslabsListing.buildMyslabsSku`), read back by shape only. */
const NB_SKU = /^NB3-([0-9a-f]{8})-([A-Za-z0-9]+)-(R-[A-E](?:-S|-[A-Za-z0-9]{16,40})?|G-[A-Z]{2,5}-\d{1,2}(?:\.\d{1,2})?(?:-[A-Za-z0-9._-]+)?)$/;

export interface ParsedMyslabsSku {
  /** Unchecked: the caller normalises it (`ctx.db.normalizeId`). */
  cardId: string;
  listingKey: string;
}

/**
 * Whether `sku` is NB's own SKU shape FOR THIS OWNER (`ownerPart` is
 * `myslabsSkuOwnerPart(ownerId)`), and what it names. A shape check, never a
 * lookup. Another owner's SKU on a shared MySlabs account is not this owner's.
 */
export function parseMyslabsSku(sku: string | null | undefined, ownerPart: string): ParsedMyslabsSku | null {
  if (typeof sku !== "string") return null;
  const m = NB_SKU.exec(sku);
  return m && m[1] === ownerPart ? { cardId: m[2], listingKey: m[3] } : null;
}

/** The NB condition a raw sale carries until the apply knows the copy it lowered (a code folds several NB conditions). */
const PROVISIONAL_CONDITION: Readonly<Record<string, NbCondition>> = {
  A: "Near Mint",
  B: "Excellent",
  C: "Very Good",
  D: "Good",
  E: "Poor",
};

/** A graded sale's words: "PSA 10", "BGS 9.5" (the cert is in the SKU, not the label). */
export function myslabsGradedSaleCondition(grading: { grader: string; grade: string }): string {
  return `${grading.grader} ${grading.grade}`;
}

/**
 * The condition a sale line is stored with, from NB's own SKU: raw = the copy
 * condition (provisional for code A, which holds Mint and Near Mint: the apply
 * replaces it with the lowered copy's), graded = "PSA 10". "" for a slab that
 * is not NB's (Jason: no NB condition to claim).
 */
export function myslabsSaleConditionOf(sku: ParsedMyslabsSku | null): string {
  if (!sku) return "";
  if (sku.listingKey.startsWith("R-")) return PROVISIONAL_CONDITION[sku.listingKey.slice(2, 3)] ?? "";
  const m = /^G-([A-Z]+)-(\d{1,2}(?:\.\d{1,2})?)/.exec(sku.listingKey);
  return m ? myslabsGradedSaleCondition({ grader: m[1], grade: m[2] }) : "";
}

// ── The webhook's three events ──────────────────────────────────────────────

/** The events MySlabs posts (`services/fake-bsc/CONTRACT.md`, "Fake MySlabs"); anything else is ignored. */
export const MYSLABS_WEBHOOK_EVENTS = ["SOLD_PAYMENT_PENDING", "PAYMENT_COMPLETE", "NON_PAYMENT"] as const;
export type MyslabsWebhookEvent = (typeof MYSLABS_WEBHOOK_EVENTS)[number];

export function isMyslabsWebhookEvent(value: unknown): value is MyslabsWebhookEvent {
  return typeof value === "string" && (MYSLABS_WEBHOOK_EVENTS as readonly string[]).includes(value);
}
