/**
 * NEO-364 — the inventory's quick quantity entry: which box the Checklists
 * fields count and fill (the target box), and what "the quantity" of a card
 * in a box means. Pure, so both stores and the tests read the same rules.
 *
 * The target box (D8): `box=<id>` on the URL wins; else the collector's last
 * pick on this device (`localStorage`, one key per signed-in collector, one
 * for the demo); else Unsorted. An id that is not one of the collector's
 * boxes (deleted, a binder, the trade pile, someone else's) reads as
 * Unsorted, quietly. Every storage access is wrapped: a private window or
 * blocked site data just forgets the pick.
 *
 * The quantity (D9, NEO-844): the field shows EVERY copy of the card in the
 * box, and typing sets that total. The server still sets only the PLAIN
 * copies (`setBoxQuantity`), so the row sends the typed total less the box's
 * detailed copies. A plain line is raw (no grade), in the collector's default
 * condition (or none, stored before NEO-380), with no serial, cost, location
 * or notes, and not up for trade; its pocket or row, its acquired date and
 * whether it has photos do not matter (NEO-431: a photo alone sets no line
 * apart, so a card added by hand with photos is the line this field edits).
 * Every other copy is "detailed": the field counts it but never changes it,
 * and the row says what sets it apart ("1 PSA 9", "has a note").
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
    !copy.upForTrade
  );
}

/** A card's lines in one box. */
export function linesInBox(copies: readonly Copy[] | undefined, boxId: ContainerId | undefined): Copy[] {
  if (!copies || !boxId) return [];
  return copies.filter((c) => c.homeId === boxId && c.quantity > 0);
}

/** The card's plain copies in the box, quantities summed: what the server's count sets. */
export function plainQuantity(lines: readonly Copy[], defaultCondition: Condition = DEFAULT_CONDITION): number {
  return lines.reduce((n, c) => (isPlainLine(c, defaultCondition) ? n + c.quantity : n), 0);
}

/** Every copy of the card in the box, quantities summed: what the field shows. */
export function boxTotal(lines: readonly Copy[]): number {
  return lines.reduce((n, c) => n + c.quantity, 0);
}

/** The copies in the box that are not plain: counted by the field, never changed by it. */
export function detailedQuantity(lines: readonly Copy[], defaultCondition: Condition = DEFAULT_CONDITION): number {
  return lines.reduce((n, c) => (isPlainLine(c, defaultCondition) ? n : n + c.quantity), 0);
}

/** Every copy of the card in every box handed in (the prop already leaves out binders): the in-stock number. */
export function stockTotal(copies: readonly Copy[]): number {
  return copies.reduce((n, c) => (c.quantity > 0 ? n + c.quantity : n), 0);
}

/**
 * What sets one detailed copy apart. A `label` is a grade, a serial, a trade
 * flag or a condition other than the default ("PSA 9", "23/50", "for trade",
 * "Raw Mint"). With none of those, the copy is set apart by details only the
 * drawer shows, and `has` names them ("a note and a cost"); a photo never
 * sets a copy apart (NEO-431).
 */
type Trait = { kind: "label"; text: string } | { kind: "has"; text: string };

/** "a note", "a note and a cost", "a note, a cost and a location". */
function joinAnd(parts: readonly string[]): string {
  return parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

function traitOf(copy: Copy, defaultCondition: Condition): Trait {
  const condition = copy.condition && copy.condition !== defaultCondition ? copy.condition : undefined;
  const base = copy.graded ? `${copy.graded.grader} ${copy.graded.grade || "?"}`.trim() : condition ? `Raw ${condition}` : "";
  const label = [base, copy.serialNumber, copy.upForTrade ? "for trade" : ""].filter(Boolean).join(" ");
  if (label) return { kind: "label", text: label };
  const has: string[] = [];
  if (copy.notes) has.push("a note");
  if (copy.costBasis !== undefined && copy.costBasis !== null) has.push("a cost");
  if (copy.minPrice !== undefined) has.push("a minimum price");
  if (copy.location) has.push("a location");
  return { kind: "has", text: joinAnd(has) };
}

/** The box's detailed copies grouped by what sets them apart, in first-seen order. */
function detailedGroups(lines: readonly Copy[], defaultCondition: Condition): { trait: Trait; quantity: number }[] {
  const groups: { trait: Trait; quantity: number }[] = [];
  for (const copy of lines) {
    if (isPlainLine(copy, defaultCondition)) continue;
    const trait = traitOf(copy, defaultCondition);
    const same = groups.find((g) => g.trait.kind === trait.kind && g.trait.text === trait.text);
    if (same) same.quantity += copy.quantity;
    else groups.push({ trait, quantity: copy.quantity });
  }
  return groups;
}

/**
 * What sets the card's copies apart, read-only beside the row: the picked
 * box's detailed copies ("1 PSA 9", "2 with a note", or "has a note" when the
 * box's only copy carries details alone), then each other box's count ("3 in
 * Monster Box"). `null` when there is nothing to say. Plain copies are never
 * mentioned: the number they make is the in-stock number and the field.
 */
export function setApartText(
  copies: readonly Copy[],
  boxId: ContainerId | undefined,
  defaultCondition: Condition = DEFAULT_CONDITION,
): string | null {
  const here = linesInBox(copies, boxId);
  const groups = detailedGroups(here, defaultCondition);
  const parts: string[] = [];
  const only = here.length === 1 && here[0].quantity === 1 ? groups[0] : undefined;
  if (only && only.trait.kind === "has") parts.push(`has ${only.trait.text}`);
  else {
    for (const g of groups) parts.push(g.trait.kind === "label" ? `${g.quantity} ${g.trait.text}` : `${g.quantity} with ${g.trait.text}`);
  }
  const elsewhere: { name: string; quantity: number }[] = [];
  for (const copy of copies) {
    if (copy.quantity <= 0 || copy.homeId === boxId) continue;
    const name = copy.homeName ?? "a box";
    const same = elsewhere.find((e) => e.name === name);
    if (same) same.quantity += copy.quantity;
    else elsewhere.push({ name, quantity: copy.quantity });
  }
  for (const e of elsewhere) parts.push(`${e.quantity} in ${e.name}`);
  return parts.length > 0 ? parts.join(", ") : null;
}

/**
 * Why a total below the box's detailed copies is refused: the copies a typed
 * number can never remove, and where to remove them ("1 has a note. Remove it
 * in Details.").
 */
export function belowDetailedMessage(lines: readonly Copy[], defaultCondition: Condition = DEFAULT_CONDITION): string {
  const groups = detailedGroups(lines, defaultCondition);
  const reasons = groups.map((g) => {
    const many = g.quantity !== 1;
    return g.trait.kind === "label"
      ? `${g.quantity} ${many ? "are" : "is"} ${g.trait.text}`
      : `${g.quantity} ${many ? "have" : "has"} ${g.trait.text}`;
  });
  const n = groups.reduce((sum, g) => sum + g.quantity, 0);
  return `${reasons.join(", ")}. Remove ${n === 1 ? "it" : "them"} in Details.`;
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
