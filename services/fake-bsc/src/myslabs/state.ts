/**
 * One namespace's fake MySlabs seller account, in memory (CONTRACT.md, "Fake
 * MySlabs", "Account state"). It hangs off the namespace's BSC state
 * (`NamespaceState.myslabs`), so `/__fake/reset` clears it with the rest of
 * the run and nothing else has to know about it. Tokens are not here: they
 * are sealed and stateless (`tokens.ts`).
 */
import { randomInt } from "node:crypto";
import type { NamespaceState } from "../state";

export type SlabStatus = "ON_SALE" | "PAYMENT_PENDING" | "SOLD";
export type SlabEvent = "SOLD_PAYMENT_PENDING" | "PAYMENT_COMPLETE" | "NON_PAYMENT";
export const SLAB_EVENTS: readonly SlabEvent[] = ["SOLD_PAYMENT_PENDING", "PAYMENT_COMPLETE", "NON_PAYMENT"];

export function isSlabEvent(v: unknown): v is SlabEvent {
  return typeof v === "string" && (SLAB_EVENTS as readonly string[]).includes(v);
}

export interface FakePayment {
  id: number;
  /** ISO 8601; null until the buyer pays (and for ever after a NON_PAYMENT). */
  completionDate: string | null;
  buyer: string;
  buyerEmail: string;
  invoiceId: string;
  priceCents: number;
  feeCents: number;
  address: Record<string, string>;
  trackingNumber: string | null;
}

export interface Slab {
  id: number;
  title: string;
  description: string | null;
  publishType: string;
  category: string;
  cardType: string | null;
  lotType: string | null;
  grade: number | null;
  condition: string | null;
  year: number;
  priceCents: number;
  shippingCents: number;
  forSale: boolean;
  allowOffer: boolean;
  minimumOffer: number | null;
  image1: string | null;
  image2: string | null;
  externalId: string | null;
  createdAt: number;
  updatedAt: number;
  viewCount: number;
  status: SlabStatus;
  soldAt: number | null;
  /** The sale's payment; set by SOLD_PAYMENT_PENDING, kept after NON_PAYMENT (the API shows it only once paid). */
  payment: FakePayment | null;
  /** Offers a seller has not answered; a delete with `reject_pending_offers` clears them, one without is refused. */
  pendingOffers: number;
  /** The webhook envelope of each event the control routes marked, as it was when marked. */
  envelopes: Partial<Record<SlabEvent, unknown>>;
}

export interface MyslabsAccountState {
  slabs: Map<number, Slab>;
  lastSlabId: number;
  lastPaymentId: number;
  /** The seller's vacation mode (NEO-819): while on, the for-sale and no-status `my/slabs` lists answer `[]`. Off by default; cleared by a reset with the account. */
  vacation: boolean;
}

export const MAX_SLABS = 5000;

export function newAccountState(): MyslabsAccountState {
  // A random start, so two namespaces' slab ids do not collide in a log.
  return { slabs: new Map(), lastSlabId: randomInt(100_000, 900_000), lastPaymentId: randomInt(1000, 9000), vacation: false };
}

/** The namespace's seller account, created on first use. */
export function accountOf(space: NamespaceState): MyslabsAccountState {
  space.myslabs ??= newAccountState();
  return space.myslabs;
}

export function centsToValue(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** The API's number form of an amount (`12.5`), as the real slab responses carry `price` and `shipping_cost`. */
export function centsToNumber(cents: number): number {
  return Number((cents / 100).toFixed(2));
}
