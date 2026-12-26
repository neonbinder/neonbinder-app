/**
 * NEO-364 — the inventory's quick quantity entry: which box the Checklists
 * fields count and fill (the target box), and what "the quantity" of a card
 * means. Pure, so both stores and the tests read the same rules.
 *
 * The target box (D8): `box=<id>` on the URL wins; else the collector's last
 * pick on this device (`localStorage`, one key per signed-in collector, one
 * for the demo); else Unsorted. An id that is not one of the collector's
 * boxes (deleted, a binder, the trade pile, someone else's) reads as
 * Unsorted, quietly. Every storage access is wrapped: a private window or
 * blocked site data just forgets the pick.
 *
 * The quantity (D9, NEO-844): the field is the card's RAW count, every
 * ungraded copy in every one of the dealer's boxes (a graded copy is a chip
 * on the row, never counted here). The copies are read as raw
 * RECORDS: all the PLAIN raw lines of one box are one record (the server's
 * `setBoxQuantity` sets them together, whatever their acquired dates or
 * photos), and each raw line that is not plain (a note, a cost, its own
 * price, a serial, a condition other than the default, up for trade, a
 * location) is a record of its own. With no record the field adds to the
 * target box; with one, a raise adds plain copies to the target box and a
 * lowering changes that record in place, wherever it sits; with two or more
 * it is only their sum, and the changes are made in Details.
 * A plain line is raw (no grade), in the collector's default condition (or
 * none, stored before NEO-380), with no serial, cost, location or notes, and
 * not up for trade (NEO-431: a photo alone sets no line apart).
 */

import { boxesOf, systemContainer } from "../data/store";
import { DEFAULT_CONDITION, type Condition, type Container, type ContainerId, type Copy } from "../data/types";

/** The URL param that names the target box (and, on the Inventory list, the rail's box). */
export const TARGET_BOX_PARAM = "box";

/**
 * The most copies a box line can hold. Keep in step with
 * `MAX_COPY_QUANTITY` in `convex/collection.ts` (a client module cannot
 * import the server's; the server refuses past it anyway).
 */
export const MAX_BOX_QUANTITY = 999;

/** Why a count past the cap is refused: the server's own words. */
export const QUANTITY_RANGE_MESSAGE = `Quantity is a whole number from 0 to ${MAX_BOX_QUANTITY}.`;

/** How many digits the field takes: one past the cap, so 1000 is refused, never cut to 100. */
export const QUANTITY_FIELD_DIGITS = String(MAX_BOX_QUANTITY).length + 1;

/** The demo's key: one visitor, no account. */
export const DEMO_TARGET_BOX_KEY = "nb.demo.targetBox";

/**
 * Where the last pick is kept on this device: per collector in the app,
 * one key in the demo. `null` while the app does not know who is signed in
 * (nothing is read or kept until it does).
 */
export function targetBoxStorageKey(userId: string | null | undefined, demo: boolean): string | null {
  if (demo) return DEMO_TARGET_BOX_KEY;
  return userId ? `nb.inventory.targetBox.${userId}` : null;
}

/** The kept pick, or null (none, or storage refused). */
export function readStoredTargetBox(key: string | null): string | null {
  if (!key) return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Keeps the pick; a refusal is ignored (the pick still holds on the URL). */
export function writeStoredTargetBox(key: string | null, id: ContainerId): void {
  if (!key) return;
  try {
    window.localStorage.setItem(key, id);
  } catch {
    // Private window or blocked site data: the device forgets, the URL remembers.
  }
}

/**
 * The box the fields count: the URL's, else the kept one, else Unsorted (the
 * first box when the shelf has no Unsorted yet). Only a box can be the
 * target. `undefined` while the shelf loads.
 */
export function resolveTargetBox(
  containers: readonly Container[] | undefined,
  urlId: string | null,
  storedId: string | null,
): Container | undefined {
  if (!containers) return undefined;
  const boxes = boxesOf(containers);
  const find = (id: string | null) => (id ? boxes.find((b) => b.id === id) : undefined);
  return find(urlId) ?? find(storedId) ?? systemContainer(containers, "unsorted") ?? boxes[0];
}

// ---------------------------------------------------------------------------
// The quantity
// ---------------------------------------------------------------------------

/**
 * True when a line is plain: raw in the default condition, nothing else noted
 * about it, not up for trade, with or without photos (D9, NEO-431). The
 * server's `isPlainLine` (convex/collectionInventory.ts) decides what a quick
 * count may change, so this must read every line the same way: a line it
 * counts here and the server won't touch would be a count the field can never
 * set.
 */
export function isPlainLine(copy: Copy, defaultCondition: Condition = DEFAULT_CONDITION): boolean {
  return (
    !copy.graded &&
    (!copy.condition || copy.condition === defaultCondition) &&
    !copy.serialNumber &&
    (copy.costBasis === undefined || copy.costBasis === null) &&
    copy.minPrice === undefined &&
    !copy.location &&
    !copy.notes &&
    !copy.listingLabel &&
    !copy.upForTrade
  );
}

/** A card's lines in one box. */
export function linesInBox(copies: readonly Copy[] | undefined, boxId: ContainerId | undefined): Copy[] {
  if (!copies || !boxId) return [];
  return copies.filter((c) => c.homeId === boxId && c.quantity > 0);
}

/**
 * One thing the raw count can change as a unit. `plain`: all of a box's plain
 * raw lines together (the server counts them as one). `line`: one raw line
 * that is not plain.
 */
export type RawRecord =
  | { kind: "plain"; boxId: ContainerId; boxName: string; quantity: number }
  | { kind: "line"; boxId: ContainerId; boxName: string; quantity: number; copy: Copy };

/** The card's raw (ungraded) copies as records, in first-seen order. */
export function rawRecords(copies: readonly Copy[] | undefined, defaultCondition: Condition = DEFAULT_CONDITION): RawRecord[] {
  const out: RawRecord[] = [];
  for (const copy of copies ?? []) {
    if (copy.quantity <= 0 || copy.graded) continue;
    const boxName = copy.homeName ?? "a box";
    if (!isPlainLine(copy, defaultCondition)) {
      out.push({ kind: "line", boxId: copy.homeId, boxName, quantity: copy.quantity, copy });
      continue;
    }
    const same = out.find((r) => r.kind === "plain" && r.boxId === copy.homeId);
    if (same) same.quantity += copy.quantity;
    else out.push({ kind: "plain", boxId: copy.homeId, boxName, quantity: copy.quantity });
  }
  return out;
}

/** The field's number: every raw copy, over every record. */
export function rawTotal(records: readonly RawRecord[]): number {
  return records.reduce((n, r) => n + r.quantity, 0);
}

/** Why the field cannot be typed over when the raw copies are in two or more records. */
export const SPLIT_RECORDS_MESSAGE = "Split across more than one record. Open Details to change it.";

/** One graded copy of the card: a chip, each its own line's way into Details. */
export interface GradedCopy {
  copy: Copy;
  /** "PSA 9". */
  grade: string;
}

/**
 * The card's in-stock graded copies, one entry per copy (a line of two is two
 * entries, both opening the same line), in the order the lines came.
 */
export function gradedCopies(copies: readonly Copy[] | undefined): GradedCopy[] {
  const out: GradedCopy[] = [];
  for (const copy of copies ?? []) {
    if (copy.quantity <= 0 || !copy.graded) continue;
    const grade = `${copy.graded.grader} ${copy.graded.grade || "?"}`.trim();
    for (let i = 0; i < copy.quantity; i++) out.push({ copy, grade });
  }
  return out;
}

/** The notes on the card's in-stock copies, one per copy that has one. */
export function noteTexts(copies: readonly Copy[] | undefined): string[] {
  return (copies ?? []).filter((c) => c.quantity > 0 && c.notes.trim() !== "").map((c) => c.notes.trim());
}

/**
 * The prices of the card's raw copies in stock: each copy's own minimum
 * price, else the checklist's common price. Graded copies never enter it, and
 * a copy with neither price says nothing. A copy is for sale exactly when its
 * home is a box (the comment on `CopyDetails`), and the prop only ever holds
 * box copies, so a trade flag leaves none out.
 */
export function rawPrices(copies: readonly Copy[] | undefined, commonPrice: number | null | undefined): number[] {
  const out: number[] = [];
  for (const copy of copies ?? []) {
    if (copy.quantity <= 0 || copy.graded) continue;
    const price = copy.minPrice ?? commonPrice ?? undefined;
    if (price !== undefined) out.push(price);
  }
  return out;
}

/** "$5" for a whole number of dollars, else "$0.18". */
function dollars(cents: number): string {
  return cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;
}

/**
 * What the row says the card's raw copies sell at: one price ("$0.18"), or
 * lowest to highest when they differ ("$0.18-$5"). `null` when no raw copy has
 * a price known, or there are none in stock.
 */
export function priceRange(copies: readonly Copy[] | undefined, commonPrice: number | null | undefined): { text: string; spoken: string } | null {
  const cents = rawPrices(copies, commonPrice).map((p) => Math.round(p * 100));
  if (cents.length === 0) return null;
  const low = Math.min(...cents);
  const high = Math.max(...cents);
  if (low === high) return { text: dollars(low), spoken: `Price ${dollars(low)}` };
  return { text: `${dollars(low)}-${dollars(high)}`, spoken: `Price ${dollars(low)} to ${dollars(high)}` };
}

/**
 * What a typed value reads as: a whole number, or `null` (blank or
 * unreadable: the field goes back to what it was). Never capped here: a
 * count past `MAX_BOX_QUANTITY` is refused by the row, not cut down.
 */
export function parseQuantity(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  return Number(trimmed);
}

/** True when a count fits a box line (0 to the cap). */
export function quantityInRange(quantity: number): boolean {
  return Number.isInteger(quantity) && quantity >= 0 && quantity <= MAX_BOX_QUANTITY;
}

/**
 * "Add a range" text in the words the range reader knows: "skip 12" is
 * "-12" ("1-20, skip 12, skip 15-17"), so nobody has to type what reads as
 * a negative number. Each "skip" takes back the one number or run after it.
 */
export function rangeWords(text: string): string {
  return text.replace(/\bskip\s*(?=#?\w)/gi, "-");
}

// ---------------------------------------------------------------------------
// The commit queue (D10)
// ---------------------------------------------------------------------------

/**
 * One page's writes, in the order the fields were left: a blur never waits
 * for the write before it, and the writes never pass one another. A task's
 * failure is its own; the queue carries on.
 */
export interface CommitQueue {
  enqueue<T>(task: () => Promise<T>): Promise<T>;
}

export function createCommitQueue(): CommitQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    enqueue<T>(task: () => Promise<T>): Promise<T> {
      const run = tail.then(task);
      tail = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
}
