import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_COPIES_PER_CART, MAX_STICKERS_PER_CART, spreadAgreedCents } from "@/convex/lib/inPersonSales";
import type { PayMethod } from "@/lib/sale/payment-links";

/**
 * NEO-831 — the buyer's stack on a seller's sale page: the cards they scanned
 * (by sticker token) and the loose dollar amounts (old `?amt=` links), a cart
 * id the sale is recorded under, an optional changed total and the receipt of
 * the last pay tap. It lives in localStorage per seller, so a refresh or a
 * pasted link keeps it. Newest on top.
 *
 * Only tokens live here, never a price: the page reads every price live
 * (`inPersonSales.stack`). Jason: "show the prices in real time. So if a card
 * is stickered $5 and we've now adjusted it to $2.99 we should be showing the
 * buyer $3".
 */

export interface StickerRow {
  kind: "sticker";
  token: string;
  quantity: number;
  addedAt: number;
}
export interface ExtraRow {
  kind: "extra";
  cents: number;
  id: string;
}
export type StackRow = StickerRow | ExtraRow;

/** The key a row is removed, restored and rendered by. */
export const rowKey = (row: StackRow): string => (row.kind === "sticker" ? row.token : row.id);

/** What the receipt's status line says: the answer `record` gave (or how it failed). */
export type ReceiptAnswer = "sending" | "pending" | "paid" | "none" | "prices_changed" | "too_many_waiting" | "failed";

export interface ReceiptLine {
  key: string;
  label: string;
  detail: string | null;
  quantity: number;
  cents: number;
}

export interface Receipt {
  /** The cart the sale was recorded under: the receipt reads its status by this, since the stack itself starts over once the sale is recorded. */
  cartId: string;
  /** The short code the seller's Sales list shows, once the sale is recorded. */
  orderNo?: string;
  method: PayMethod;
  cents: number;
  lines: ReceiptLine[];
  /** "none": nothing was recorded (only Extra rows, S2). */
  answer: ReceiptAnswer;
}

export interface SaleStackState {
  cartId: string;
  rows: StackRow[];
  /** The buyer's changed total in cents, or null for the list total. */
  changedCents: number | null;
  receipt: Receipt | null;
}

const STACK_PREFIX = "nb_sale_stack_";
export const stackStorageKey = (username: string) => `${STACK_PREFIX}${username}`;
/** The running total the page kept before the stack (an amount in dollars). */
const OLD_TOTAL_KEY = (username: string) => `sale_total_${username}`;

/** A cart id: 16 random bytes, 22 base64url characters (`CART_ID_RE`). */
export function newCartId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function newExtraId(): string {
  return newCartId().slice(0, 10);
}

function freshState(): SaleStackState {
  return { cartId: newCartId(), rows: [], changedCents: null, receipt: null };
}

function isRow(value: unknown): value is StackRow {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  if (row.kind === "sticker") {
    return typeof row.token === "string" && Number.isInteger(row.quantity) && (row.quantity as number) >= 1;
  }
  if (row.kind === "extra") {
    return typeof row.id === "string" && Number.isInteger(row.cents) && (row.cents as number) >= 1;
  }
  return false;
}

function readState(username: string): SaleStackState {
  try {
    const raw = localStorage.getItem(stackStorageKey(username));
    if (!raw) return freshState();
    const parsed = JSON.parse(raw) as Partial<SaleStackState> | null;
    if (!parsed || typeof parsed.cartId !== "string" || !Array.isArray(parsed.rows)) return freshState();
    const seen = new Set<string>();
    const rows = parsed.rows.filter(isRow).filter((row) => {
      const key = rowKey(row);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return {
      cartId: parsed.cartId,
      rows,
      changedCents: Number.isInteger(parsed.changedCents) ? (parsed.changedCents as number) : null,
      receipt: parsed.receipt && typeof parsed.receipt === "object" ? (parsed.receipt as Receipt) : null,
    };
  } catch {
    return freshState();
  }
}

/** What a scan did to the stack. */
export type AddOutcome = "added" | "none_left" | "full";

export function useSaleStack(username: string) {
  const [state, setState] = useState<SaleStackState>(() => readState(username));
  // The latest committed state, so a handler reads what the last handler wrote even before the next render.
  const latest = useRef(state);
  const commit = useCallback((next: SaleStackState) => {
    latest.current = next;
    setState(next);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(stackStorageKey(username), JSON.stringify(state));
    } catch {
      // storage full or blocked: the stack still works for this visit
    }
  }, [state, username]);

  // S3: a running total from before the stack becomes one Extra row, once; its key is then removed, so no buyer loses a total mid-show.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(OLD_TOTAL_KEY(username));
      if (raw === null) return;
      localStorage.removeItem(OLD_TOTAL_KEY(username));
      const cents = Math.round((parseFloat(raw) || 0) * 100);
      if (cents >= 1) {
        const cur = latest.current;
        commit({ ...cur, rows: [{ kind: "extra", cents, id: newExtraId() }, ...cur.rows] });
      }
    } catch {
      // storage blocked: nothing to carry over
    }
  }, [username, commit]);

  /** One more of this card. `held` is how many the seller has, once the page knows it (D2: up to the quantity held). */
  const addSticker = useCallback(
    (token: string, held?: number): AddOutcome => {
      const cur = latest.current;
      const existing = cur.rows.find((r): r is StickerRow => r.kind === "sticker" && r.token === token);
      if (existing) {
        if (held !== undefined && existing.quantity >= held) return "none_left";
        if (copiesIn(cur.rows) >= MAX_COPIES_PER_CART) return "full";
        commit({
          ...cur,
          rows: cur.rows.map((r) => (r === existing ? { ...existing, quantity: existing.quantity + 1 } : r)),
        });
        return "added";
      }
      if (cur.rows.filter((r) => r.kind === "sticker").length >= MAX_STICKERS_PER_CART || copiesIn(cur.rows) >= MAX_COPIES_PER_CART) {
        return "full";
      }
      commit({ ...cur, rows: [{ kind: "sticker", token, quantity: 1, addedAt: Date.now() }, ...cur.rows] });
      return "added";
    },
    [commit],
  );

  const addExtra = useCallback(
    (cents: number) => {
      if (!Number.isInteger(cents) || cents < 1) return;
      const cur = latest.current;
      commit({ ...cur, rows: [{ kind: "extra", cents, id: newExtraId() }, ...cur.rows] });
    },
    [commit],
  );

  const removeRow = useCallback(
    (key: string): { row: StackRow; index: number } | null => {
      const cur = latest.current;
      const index = cur.rows.findIndex((r) => rowKey(r) === key);
      if (index < 0) return null;
      commit({ ...cur, rows: cur.rows.filter((_, i) => i !== index) });
      return { row: cur.rows[index], index };
    },
    [commit],
  );

  /** Undo a removal: the row goes back where it was. */
  const restoreRow = useCallback(
    (row: StackRow, index: number) => {
      const cur = latest.current;
      if (cur.rows.some((r) => rowKey(r) === rowKey(row))) return;
      const rows = [...cur.rows];
      rows.splice(Math.min(index, rows.length), 0, row);
      commit({ ...cur, rows });
    },
    [commit],
  );

  const setChangedCents = useCallback(
    (changedCents: number | null) => commit({ ...latest.current, changedCents }),
    [commit],
  );

  const setReceipt = useCallback((receipt: Receipt | null) => commit({ ...latest.current, receipt }), [commit]);

  /**
   * The answer `record` gave, written to the receipt it belongs to (the same cart).
   * Once the sale is recorded (waiting or confirmed) the stack is a new cart: Back from
   * the receipt lands on an empty stack, so the same cards are never paid for twice. The
   * receipt keeps its own copy of the items and its own cart id.
   */
  const setReceiptAnswer = useCallback(
    (cartId: string, answer: ReceiptAnswer, orderNo?: string) => {
      const cur = latest.current;
      if (cur.receipt?.cartId !== cartId) return;
      const receipt = { ...cur.receipt, answer, ...(orderNo !== undefined ? { orderNo } : {}) };
      const recorded = answer === "pending" || answer === "paid";
      if (recorded && cur.cartId === cartId) {
        commit({ cartId: newCartId(), rows: [], changedCents: null, receipt });
      } else {
        commit({ ...cur, receipt });
      }
    },
    [commit],
  );

  /** "Start a new stack": rows, cart id, total and receipt all go. */
  const startNew = useCallback(() => commit(freshState()), [commit]);

  return {
    cartId: state.cartId,
    rows: state.rows,
    changedCents: state.changedCents,
    receipt: state.receipt,
    addSticker,
    addExtra,
    removeRow,
    restoreRow,
    setChangedCents,
    setReceipt,
    setReceiptAnswer,
    startNew,
  };
}

function copiesIn(rows: readonly StackRow[]): number {
  let n = 0;
  for (const r of rows) if (r.kind === "sticker") n += r.quantity;
  return n;
}

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

/** A row that counts toward the total: its list price per copy (whole dollars for a card), its copies. */
export interface PricedRow {
  key: string;
  sticker: boolean;
  listCents: number;
  quantity: number;
}

export interface StackTotals {
  /** The list total: every priced row at its live price. */
  listCents: number;
  /** What the buyer pays: the changed total when one stands, else the list total. */
  totalCents: number;
  /** True when a changed total stands (and differs from the list). */
  changed: boolean;
  /** Each row's cents after the spread (the whole row, every copy), by key. */
  rowCents: Record<string, number>;
  /** The card rows' list total: what `record` is told to expect. */
  stickerListCents: number;
  /** The card rows' share of the total: what `record` is told the buyer agreed (never under $1.00 when sent). */
  stickerAgreedCents: number;
}

/** The card rows' share of an agreed total, `null` when it can't stand ("the page never sends agreedCents below 100"). */
function spreadOver(rows: readonly PricedRow[], agreedCents: number): { rowCents: Record<string, number>; sticker: number } | null {
  if (agreedCents < 100 || rows.length === 0) return null;
  const spread = spreadAgreedCents(rows, agreedCents);
  const rowCents: Record<string, number> = {};
  let sticker = 0;
  rows.forEach((row, i) => {
    const sum = spread[i].reduce((a, b) => a + b, 0);
    rowCents[row.key] = sum;
    if (row.sticker) sticker += sum;
  });
  if (rows.some((r) => r.sticker) && sticker < 100) return null;
  return { rowCents, sticker };
}

/** True when the buyer's total can't be taken: the card rows would be left under $1.00 (refused on the page). */
export function offerTooLow(rows: readonly PricedRow[], agreedCents: number): boolean {
  return rows.length > 0 && spreadOver(rows, agreedCents) === null;
}

/**
 * A6: "make the total $ number something the buyer can update ... lower ... Or
 * if they go higher ... spread the adjustment across all of the items". The
 * spread is `spreadAgreedCents` (the one the server stores the sale with) over
 * every row, Extra rows included (S12); the card rows' share is what goes to
 * the server. A changed total that can't stand (the card rows would fall under
 * $1.00, e.g. after a card came off the stack) reads as the list total.
 */
export function stackTotals(rows: readonly PricedRow[], changedCents: number | null): StackTotals {
  let listCents = 0;
  let stickerListCents = 0;
  for (const r of rows) {
    listCents += r.listCents * r.quantity;
    if (r.sticker) stickerListCents += r.listCents * r.quantity;
  }
  const plain: Record<string, number> = {};
  for (const r of rows) plain[r.key] = r.listCents * r.quantity;
  const offer = changedCents !== null && changedCents !== listCents ? spreadOver(rows, changedCents) : null;
  if (changedCents !== null && offer) {
    return { listCents, totalCents: changedCents, changed: true, rowCents: offer.rowCents, stickerListCents, stickerAgreedCents: offer.sticker };
  }
  return { listCents, totalCents: listCents, changed: false, rowCents: plain, stickerListCents, stickerAgreedCents: stickerListCents };
}

/** "$35", "$35.50": whole dollars without cents ("everything should be using the rounded numbers"). */
export function formatDollars(cents: number): string {
  const whole = cents % 100 === 0;
  const text = (cents / 100).toLocaleString("en-US", {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return `$${text}`;
}

/** What a buyer typed for a total ("12", "12.5", "$12.50") as cents; null when it isn't an amount. */
export function parseDollarsToCents(text: string): number | null {
  const m = /^\s*\$?\s*(\d{1,6})(?:\.(\d{1,2}))?\s*$/.exec(text);
  if (!m) return null;
  const cents = Number(m[1]) * 100 + (m[2] ? Number(m[2].padEnd(2, "0")) : 0);
  return cents >= 1 ? cents : null;
}

/**
 * The seller whose stack a buyer is still holding, for a link that has lost its
 * seller (a sticker that is no longer for sale): the stored stack with cards in
 * it, the most recently scanned first. Null when none holds anything.
 */
export function findOpenStack(): string | null {
  let best: { username: string; at: number } | null = null;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(STACK_PREFIX)) continue;
      const username = key.slice(STACK_PREFIX.length);
      const state = readState(username);
      if (state.rows.length === 0) continue;
      const at = Math.max(0, ...state.rows.map((r) => (r.kind === "sticker" ? Number(r.addedAt) || 0 : 0)));
      if (best === null || at > best.at) best = { username, at };
    }
  } catch {
    // storage blocked: no stack to go back to
  }
  return best?.username ?? null;
}
