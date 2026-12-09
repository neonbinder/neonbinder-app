/**
 * NEO-765 — a box sorted by set, the pure half: its copies in the Pick List's
 * walking order (`../walkOrder`) with a divider where the set changes and
 * where a non-Base variant starts, then dealt into the box's rows.
 *
 * Jason, 2026-12-08: "the title label always shows for the set/base, even if
 * there are no cards. The rest of the labels only show if there are cards."
 * A divider's text is "the variant name, for the Base variant it should be
 * the set's title". Display only: nothing here writes a slot.
 */

import { setLabel } from "../data/labels";
import type { Card, Copy } from "../data/types";
import { VARIANT_ROLE_LABEL } from "../pick/model";
import { cardWalkKeys, compareKeys, compareSetWalk, compareVariantWalk, naturalCompare, variantName, variantRole } from "../walkOrder";
import type { VariantRole } from "@/lib/variants/colours";
import type { CardsById } from "./model";

/** One tile of a sorted box: a divider card, or a stack of one copy line. */
export type FlowTile =
  | { kind: "divider"; key: string; role: VariantRole; text: string; label: string }
  | { kind: "copy"; copy: Copy };

function playersOf(card: Card): string {
  return card.players.map((p) => p.name).join(" / ");
}

/**
 * The box's copies in walking order, with a set divider on every set change
 * (Base colour, the set's title) and a variant divider when a non-Base
 * variant starts (its colour, its name). A copy whose card is not loaded is
 * skipped.
 */
export function setFlow(copies: readonly Copy[], cards: CardsById): FlowTile[] {
  const placed: { copy: Copy; card: Card }[] = [];
  for (const copy of copies) {
    const card = cards.get(copy.cardId);
    if (card) placed.push({ copy, card });
  }
  const keyed = placed.map((p) => ({ ...p, walk: cardWalkKeys(p.card), players: playersOf(p.card) }));
  keyed.sort(
    (a, b) =>
      compareSetWalk(a.walk, b.walk) ||
      compareVariantWalk(a.walk, b.walk) ||
      compareKeys(a.card.variant.id, b.card.variant.id) ||
      naturalCompare(a.card.cardNumber, b.card.cardNumber) ||
      naturalCompare(a.players, b.players) ||
      compareKeys(a.copy.id, b.copy.id),
  );
  const tiles: FlowTile[] = [];
  let setId: string | null = null;
  let variantId: string | null = null;
  for (const { copy, card } of keyed) {
    if (card.set.id !== setId) {
      setId = card.set.id;
      const text = setLabel(card.set);
      tiles.push({ kind: "divider", key: `set:${card.set.id}`, role: "base", text, label: `Set divider: ${text}` });
    }
    const role = variantRole(card);
    if (card.variant.id !== variantId) {
      variantId = card.variant.id;
      if (role !== "base") {
        const text = variantName(card) ?? VARIANT_ROLE_LABEL[role];
        tiles.push({
          kind: "divider",
          key: `variant:${card.variant.id}`,
          role,
          text,
          label: `${VARIANT_ROLE_LABEL[role]} divider: ${text}`,
        });
      }
    }
    tiles.push({ kind: "copy", copy });
  }
  return tiles;
}

/** What a tile counts for when the rows are dealt: a divider is one, a stack is its quantity. */
function unitsOf(tile: FlowTile): number {
  return tile.kind === "divider" ? 1 : tile.copy.quantity;
}

/**
 * Deals the tiles into `rows` rows, split evenly (Jason): perRow =
 * ceil(totalUnits / rows); a block goes into the current row while it holds
 * fewer than perRow units, otherwise the next row; the last row takes the
 * rest. A block is a run of consecutive dividers together with the copy tile
 * that follows it (a set divider and its first variant's divider travel with
 * that variant's first card), so a divider never ends a row with its cards on
 * the next; a block's units are the sum of its tiles'. A stack is never
 * split. Always `rows` arrays, empty ones included.
 */
export function flowRows(tiles: readonly FlowTile[], rows = 5): FlowTile[][] {
  const blocks: FlowTile[][] = [];
  let open: FlowTile[] = [];
  for (const tile of tiles) {
    open.push(tile);
    if (tile.kind === "copy") {
      blocks.push(open);
      open = [];
    }
  }
  // Dividers with no card after them (none today) stand as a block of their own.
  if (open.length) blocks.push(open);
  const out: FlowTile[][] = Array.from({ length: rows }, () => []);
  const total = tiles.reduce((n, t) => n + unitsOf(t), 0);
  const perRow = Math.ceil(total / rows);
  let row = 0;
  let held = 0;
  for (const block of blocks) {
    if (held >= perRow && row < rows - 1) {
      row += 1;
      held = 0;
    }
    out[row].push(...block);
    held += block.reduce((n, t) => n + unitsOf(t), 0);
  }
  return out;
}
