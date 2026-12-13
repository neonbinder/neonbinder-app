/**
 * NEO-805 — an open box whose row has more tiles than fit in a line stacks
 * them like cards standing in a real box: the cards overlap, each later one
 * showing only its edge, and the dividers stay readable. The pure half: the
 * maths, no DOM.
 *
 * Jason, 2026-12-12: "The cards should stay spread out when they all fit in a
 * row and collapse more and more to fit all of the cards in the box and its ok
 * if at some point we need to just collapse it into not being able to see
 * anything but the edges of the cards and the names on the dividers." And, on
 * the floor: the dividers go edge-on, their names written sideways, so the
 * row always stays on one line.
 *
 * A row's tiles are its cards and (in a box sorted by set) its dividers, in
 * order, each one tile. Today a tile is `TILE` wide with `GAP` between, in a
 * list padded `PAD` across, so a row fits when
 * `n * TILE + (n - 1) * GAP + PAD <= width`.
 *
 * When it does not, two regimes:
 * - Overlap: dividers stay full size; a card standing right after a card
 *   advances by `step` (not the whole `FULL`), every other tile advances by
 *   `FULL`. `step` is solved to fill the width and clamped to
 *   [`MIN_EDGE`, `FULL`].
 * - Edge-on: when `step` would drop below `MIN_EDGE` the cards are strips
 *   `MIN_EDGE` wide and each divider shrinks to a strip of its own width
 *   (its name written sideways), solved so the row fits.
 * Tiles in an open section (`spread`) keep their full size and gap in both.
 */

/** A tile's width, today's card and divider. */
export const TILE = 72;
/** The gap between tiles. */
export const GAP = 6;
/** The list's side padding (10px each side). */
export const PAD = 20;
/** What one tile takes when nothing overlaps: its width and the gap after it. */
export const FULL = TILE + GAP;
/** The thinnest a card's edge gets. */
export const MIN_EDGE = 3;
/** The thinnest an edge-on divider gets: a line of sideways 11px lettering. */
export const MIN_DIVIDER_EDGE = 14;

export type TileKind = "card" | "divider";

/** A half-open run of tile indexes, `start` up to but not including `end`. */
export interface Section {
  start: number;
  end: number;
}

/** The width `n` tiles need standing as they do today. */
export function fullWidth(n: number): number {
  return n <= 0 ? 0 : n * TILE + (n - 1) * GAP + PAD;
}

/** Whether `n` tiles stand in one line as they are. A width of 0 or less is not measured yet: it fits. */
export function fits(n: number, width: number): boolean {
  if (width <= 0) return true;
  return fullWidth(n) <= width;
}

/**
 * The section a divider opens: the divider, the dividers right after it, and
 * the cards after those up to the next divider or the row's end. It never
 * reaches past the row.
 */
export function sectionOf(kinds: readonly TileKind[], index: number): Section {
  let end = index;
  while (end < kinds.length && kinds[end] === "divider") end += 1;
  while (end < kinds.length && kinds[end] === "card") end += 1;
  return { start: index, end: Math.max(end, index + 1) };
}

/** What the CSS needs: the card advance, and the divider's width once it is edge-on (null while dividers are full size). */
export interface StackLayout {
  step: number;
  edge: number | null;
}

/**
 * Solves a row that does not fit. `spread` is the open section, whose tiles
 * keep their full size.
 */
export function stackLayout(kinds: readonly TileKind[], width: number, spread: Section | null = null): StackLayout {
  const n = kinds.length;
  const inSpread = (i: number) => spread !== null && i >= spread.start && i < spread.end;

  // Overlap: the first tile whole, a card after a card advancing `step`, everything else `FULL`.
  let fixed = PAD + TILE;
  let overlapped = 0;
  for (let i = 1; i < n; i++) {
    if (!inSpread(i) && !inSpread(i - 1) && kinds[i] === "card" && kinds[i - 1] === "card") overlapped += 1;
    else fixed += FULL;
  }
  if (overlapped === 0) {
    if (fixed <= width) return { step: FULL, edge: null };
  } else {
    const step = Math.floor((width - fixed) / overlapped);
    if (step >= MIN_EDGE) return { step: Math.min(step, FULL), edge: null };
  }

  // Edge-on: every card outside the open section is a strip, every divider outside it shares what is left.
  let strips = PAD;
  let dividers = 0;
  for (let i = 0; i < n; i++) {
    const afterSpread = i > 0 && inSpread(i - 1);
    if (inSpread(i)) strips += i === 0 ? TILE : FULL;
    else if (kinds[i] === "card") strips += MIN_EDGE + (afterSpread ? GAP : 0);
    else {
      dividers += 1;
      if (afterSpread) strips += GAP;
    }
  }
  if (dividers === 0) return { step: MIN_EDGE, edge: null };
  const edge = Math.floor((width - strips) / dividers);
  return { step: MIN_EDGE, edge: Math.min(TILE, Math.max(MIN_DIVIDER_EDGE, edge)) };
}

/** How a row is drawn. */
export type RowPlan =
  | { mode: "fit" }
  | { mode: "open" }
  | ({ mode: "stacked"; spread: Section | null } & StackLayout);

/**
 * `open` is the row spread whole, `section` the index of the divider whose
 * section is spread. A row that fits is drawn as it always was, whatever was
 * asked.
 */
export function planRow(kinds: readonly TileKind[], width: number, open: boolean, section: number | null): RowPlan {
  if (fits(kinds.length, width)) return { mode: "fit" };
  if (open) return { mode: "open" };
  const spread = section !== null && kinds[section] === "divider" ? sectionOf(kinds, section) : null;
  return { mode: "stacked", spread, ...stackLayout(kinds, width, spread) };
}
