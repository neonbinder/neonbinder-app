/**
 * NEO-831 — the pure rules of an in-person (card-show) sale. Browser-safe and
 * env-free: the sale page imports it, and so do the Convex functions, so the
 * buyer's total and the stored sale share one spread function.
 *
 * A sticker is "this card from this seller", looked up live (`saleStickers`).
 * A buyer's tap records a PENDING sale in NB's own words; the seller confirms
 * it and the copies come off (`inPersonSales.confirm`). Nothing here names a
 * marketplace: "inPerson" is NB's own venue word.
 */

import { compareCopiesOldestFirst, type AgedCopy } from "./listingCopyOrder";

// ── status words ────────────────────────────────────────────────────────────

/**
 * NB's own status words for an in-person sale (the `MYSLABS_SALE_STATUS`
 * pattern). An expired or cancelled sale is DELETED, not given a status.
 */
export const IN_PERSON_SALE_STATUS = { pending: "PENDING", paid: "PAID" } as const;
export type InPersonSaleStatus = (typeof IN_PERSON_SALE_STATUS)[keyof typeof IN_PERSON_SALE_STATUS];

/** Whether a stored in-person sale lowers NB's copies: only a confirmed (PAID) one does. */
export function inPersonDisposition(status: string): "sale" | "unknown" {
  return status === IN_PERSON_SALE_STATUS.paid ? "sale" : "unknown";
}

// ── limits ──────────────────────────────────────────────────────────────────

/** Distinct stickers in one buyer's stack. */
export const MAX_STICKERS_PER_CART = 25;
/** Copies in one buyer's stack (so at most 50 stored lines: two per sticker). */
export const MAX_COPIES_PER_CART = 100;
/** Unconfirmed sales one seller may have waiting; the seller's own tap bypasses it. */
export const MAX_OPEN_PENDING = 20;
/** How long an unconfirmed sale waits before it lapses (D5: 24 hours). */
export const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

// ── order number ────────────────────────────────────────────────────────────

/** Order-number alphabet: no 0/O, 1/I/L (read aloud and off a phone screen). 31 characters. */
const ORDER_NO_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const ORDER_NO_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{6}$/;

/**
 * A fresh six-character order number, minted on the server (never from the
 * buyer's cart id, which the buyer chose and can copy). Bytes past the largest
 * multiple of the alphabet are redrawn so every character is equally likely.
 */
export function newOrderNo(): string {
  const limit = 256 - (256 % ORDER_NO_ALPHABET.length);
  let out = "";
  while (out.length < 6) {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    for (const b of bytes) {
      if (out.length < 6 && b < limit) out += ORDER_NO_ALPHABET[b % ORDER_NO_ALPHABET.length];
    }
  }
  return out;
}

// ── shapes ──────────────────────────────────────────────────────────────────

/** A buyer's cart id: 16 random bytes, 22 base64url characters. */
export const CART_ID_RE = /^[A-Za-z0-9_-]{22}$/;
/** A sticker token: 9 random bytes, 12 base64url characters. Checked before any index read. */
export const STICKER_TOKEN_RE = /^[A-Za-z0-9_-]{12}$/;

// ── price ───────────────────────────────────────────────────────────────────

/**
 * D3: the sticker price in whole dollars, as cents. Nearest dollar, half up,
 * with a $1 minimum ($0.99 shows as $1, $0.01 as $1). Computed at read time,
 * never stored.
 */
export function wholeDollarCents(cents: number): number {
  return Math.max(100, Math.floor((cents + 50) / 100) * 100);
}

// ── spreading an agreed total ───────────────────────────────────────────────

/** One row of a stack: a sticker, or an Extra row (`quantity` 1, its own cents). */
export interface SpreadRow {
  /** Whole-dollar list price per copy, integer cents (an Extra row's own amount). */
  listCents: number;
  /** Copies of it, an integer >= 1. */
  quantity: number;
}

/**
 * A6: spreads `agreedCents` over every copy of every row, proportionally to
 * its list price, in whole cents, by largest remainder. Each copy (a unit) is
 * weighted by its row's `listCents`; every unit gets
 * `floor(agreed x weight / total)`, then the leftover cents go one each to the
 * largest fractional remainders, ties broken by row order, then unit order.
 * Works up (extras not scanned) and down (an offer).
 *
 * Returns, per row in the given order, the cents of each of its units. The
 * sum of all units is exactly `agreedCents`. Throws on a row that is not a
 * positive integer price and quantity, or an agreed total that is not a
 * non-negative integer: the callers have already validated them.
 */
export function spreadAgreedCents(rows: readonly SpreadRow[], agreedCents: number): number[][] {
  if (!Number.isSafeInteger(agreedCents) || agreedCents < 0) {
    throw new Error("The agreed total must be a whole number of cents, zero or more.");
  }
  let total = BigInt(0);
  for (const row of rows) {
    if (!Number.isSafeInteger(row.listCents) || row.listCents < 1) {
      throw new Error("A row's list price must be a whole number of cents, at least 1.");
    }
    if (!Number.isInteger(row.quantity) || row.quantity < 1) {
      throw new Error("A row's quantity must be a whole number, at least 1.");
    }
    total += BigInt(row.listCents) * BigInt(row.quantity);
  }
  if (rows.length === 0) return [];

  const agreed = BigInt(agreedCents);
  const out: number[][] = [];
  const remainders: { row: number; unit: number; rem: bigint }[] = [];
  let given = BigInt(0);
  rows.forEach((row, r) => {
    const weight = BigInt(row.listCents);
    const share = (agreed * weight) / total;
    const rem = (agreed * weight) % total;
    const units: number[] = [];
    for (let u = 0; u < row.quantity; u++) {
      units.push(Number(share));
      remainders.push({ row: r, unit: u, rem });
      given += share;
    }
    out.push(units);
  });

  let leftover = Number(agreed - given);
  remainders.sort((a, b) => (a.rem === b.rem ? a.row - b.row || a.unit - b.unit : a.rem > b.rem ? -1 : 1));
  for (const slot of remainders) {
    if (leftover === 0) break;
    out[slot.row][slot.unit] += 1;
    leftover -= 1;
  }
  return out;
}

/** One stored sale line: `quantity` copies at `priceCents` each. */
export interface SpreadLine {
  priceCents: number;
  quantity: number;
}

/**
 * Folds the per-unit cents of ONE row (`spreadAgreedCents`'s inner array) into
 * stored lines. The units of one row share a weight, so they differ by at most
 * one cent: at most two lines, in order of first appearance (the earlier units
 * took the leftover cents, so the dearer line is first). With no offer every
 * unit equals its list price and the row is one line.
 */
export function foldUnitCents(units: readonly number[]): SpreadLine[] {
  const lines: SpreadLine[] = [];
  for (const cents of units) {
    const line = lines.find((l) => l.priceCents === cents);
    if (line) line.quantity += 1;
    else lines.push({ priceCents: cents, quantity: 1 });
  }
  return lines;
}

// ── which copies a confirmed sale lowers ────────────────────────────────────

/** A candidate box copy of one sticker's group. */
export interface InPersonCopy extends AgedCopy {
  quantity: number;
  /** The copy's box is an in-person box (`listedOnMarketplaces === false`). */
  inPersonBox: boolean;
}

export interface InPersonDecrement {
  copyId: string;
  /** How many to take off this copy line, 1..its quantity. */
  by: number;
}

/** In-person boxes first, then oldest first (`compareCopiesOldestFirst`, no preferred box). */
export function compareInPersonCopies(a: InPersonCopy, b: InPersonCopy): number {
  if (a.inPersonBox !== b.inPersonBox) return a.inPersonBox ? -1 : 1;
  return compareCopiesOldestFirst(a, b);
}

/**
 * Lowers `sold` copies across a sticker's group: copies in an in-person box
 * first (the seller brought those to the table), then the rest oldest first
 * (`compareInPersonCopies`), the decrement loop shape of
 * `bscOrders.chooseCopiesToLower`. `shortfall` is what NB held fewer of than
 * sold (oversold: the copies go to 0 and the caller reports it).
 */
export function chooseInPersonCopies(
  copies: readonly InPersonCopy[],
  sold: number,
): { decrements: InPersonDecrement[]; shortfall: number } {
  if (!Number.isInteger(sold) || sold < 1) return { decrements: [], shortfall: 0 };
  const sorted = copies
    .filter((c) => Number.isInteger(c.quantity) && c.quantity > 0)
    .sort(compareInPersonCopies);
  const decrements: InPersonDecrement[] = [];
  let remaining = sold;
  for (const copy of sorted) {
    if (remaining === 0) break;
    const by = Math.min(copy.quantity, remaining);
    decrements.push({ copyId: copy.copyId, by });
    remaining -= by;
  }
  return { decrements, shortfall: remaining };
}
