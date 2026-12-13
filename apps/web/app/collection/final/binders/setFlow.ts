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
 * Deals the tiles into `rows` rows, a section never split (Jason, 2026-12-13:
 * "once a divider is in place we should complete it in that row. That didn't
 * make sense before, but now with stacking it does. We should still lean
 * towards balance, but we should treat full stacks as priority over balance.").
 *
 * A section is a run of consecutive dividers plus every copy tile up to the next
 * divider (a set divider and its first variant's divider travel with that
 * variant's cards; dividers with no cards after them stand as a section of their
 * own). The sections stay in order and are split into at most `rows` contiguous
 * groups. First goal: the fullest row holds as few units as possible (a divider
 * is one unit, a stack its quantity). Among the splits that reach it, the most
 * even one wins, the smallest sum of squared row units (so 2,2,2,2 over 3 rows
 * is 4/2/2, and 5,1,1 over 5 rows is [5][1][1][][], never a row empty while
 * another holds two sections). A tie there fills the earlier rows first. A
 * section bigger than an even share stays whole and its row simply stacks.
 * Always `rows` arrays, empty ones included.
 */
export function flowRows(tiles: readonly FlowTile[], rows = 5): FlowTile[][] {
  const sections: FlowTile[][] = [];
  for (const tile of tiles) {
    const last = sections[sections.length - 1];
    // A divider after a copy tile starts a new section; a copy joins the open one.
    if (!last || (tile.kind === "divider" && last[last.length - 1].kind === "copy")) sections.push([tile]);
    else last.push(tile);
  }
  const units = sections.map((s) => s.reduce((n, t) => n + unitsOf(t), 0));
  // Front-filled greedy: each row takes sections while it stays within the cap.
  const deal = (cap: number): number[] => {
    const starts: number[] = [0];
    let held = 0;
    units.forEach((u, i) => {
      if (held > 0 && held + u > cap) {
        starts.push(i);
        held = 0;
      }
      held += u;
    });
    return starts;
  };
  // The smallest cap the sections fit in within `rows` rows (min-max partition).
  let lo = units.reduce((m, u) => Math.max(m, u), 0);
  let hi = units.reduce((n, u) => n + u, 0);
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (deal(mid).length <= rows) hi = mid;
    else lo = mid + 1;
  }
  // Among the splits whose rows all fit the cap: fewest squared units, then the
  // earlier rows fuller. best[i][k] is the best way to hold the first i sections in
  // k rows, kept as a back-pointer plus its squared-units score; the row sizes are
  // rebuilt only to settle a tie on that score.
  const prefix = [0];
  units.forEach((u, i) => prefix.push(prefix[i] + u));
  type Split = { squares: number; from: number; held: number; prev: Split | undefined };
  const sizesOf = (split: Split): number[] => {
    const sizes: number[] = [];
    for (let s: Split | undefined = split; s; s = s.prev) sizes.unshift(s.held);
    return sizes;
  };
  /** Positive when `a` is the better split, negative when `b` is, 0 when they are the same. */
  const compare = (a: Split, b: Split): number => {
    if (a.squares !== b.squares) return b.squares - a.squares;
    const [va, vb] = [sizesOf(a), sizesOf(b)];
    for (let i = 0; i < Math.max(va.length, vb.length); i++) {
      const [x, y] = [va[i] ?? 0, vb[i] ?? 0];
      if (x !== y) return x - y;
    }
    return 0;
  };
  const n = sections.length;
  const best: (Split | undefined)[][] = Array.from({ length: n + 1 }, () => Array<Split | undefined>(rows + 1).fill(undefined));
  best[0][0] = { squares: 0, from: 0, held: 0, prev: undefined };
  for (let i = 1; i <= n; i++) {
    for (let k = 1; k <= Math.min(rows, i); k++) {
      // The last row takes sections j..i-1; going back from i-1 its units only grow, so stop at the cap.
      for (let j = i - 1; j >= k - 1; j--) {
        const held = prefix[i] - prefix[j];
        if (held > lo) break;
        const prev = best[j][k - 1];
        if (!prev) continue;
        const candidate: Split = { squares: prev.squares + held * held, from: j, held, prev: k === 1 ? undefined : prev };
        const current = best[i][k];
        // Walking j downwards, an exact tie goes to the later visit: the smaller j, the front-first split.
        if (!current || compare(candidate, current) >= 0) best[i][k] = candidate;
      }
    }
  }
  let split: Split | undefined;
  for (let k = 1; k <= Math.min(rows, n); k++) {
    const candidate = best[n][k];
    if (candidate && (!split || compare(candidate, split) > 0)) split = candidate;
  }
  const starts: number[] = [];
  for (let s = split; s; s = s.prev) starts.unshift(s.from);
  const out: FlowTile[][] = Array.from({ length: rows }, () => []);
  starts.forEach((start, r) => {
    const end = starts[r + 1] ?? n;
    out[r].push(...sections.slice(start, end).flat());
  });
  return out;
}
