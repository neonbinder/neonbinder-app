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
 * When it does not, the row collapses a little more with every tile, in this
 * order, each phase starting where the last one ends (no jump):
 * 1. Overlap: dividers stay full size; a card standing right after a card
 *    advances by `step` (not the whole `FULL`), every other tile advances by
 *    `FULL`. `step` is solved to fill the width, down to `MIN_EDGE`.
 * 2. The cards become strips `MIN_EDGE` wide, the dividers and each section's
 *    front card (the card first in the row or right after a divider) still
 *    full size; the `GAP` in front of every divider and front card shrinks
 *    from 6px to 0 as tiles are added, so turning overlap into strips is no
 *    jump.
 * 3. Front cards narrow: the width left over goes to each front card, its
 *    `head`, which narrows from `TILE` to `MIN_EDGE`.
 * 4. Dividers edge-on: the dividers share what the strips leave, each
 *    shrinking from `TILE` to `MIN_DIVIDER_EDGE`, its name written sideways
 *    only below `SIDEWAYS_AT`.
 * 5. Card edges: the dividers hold at `MIN_DIVIDER_EDGE` and the card step is
 *    solved as a fraction of a pixel from what is left.
 * 6. Last resort, once the cards are at that fractional floor: the dividers go
 *    below `MIN_DIVIDER_EDGE` too (Jason, 2026-12-13: "the dividers go edge-on
 *    too, with their names written sideways. The row always stays on one
 *    line."). The row's button is the equivalent, larger control then.
 * Nothing is ever clipped: the row always fits one line (or, with a section
 * spread wider than the row, wraps).
 * Tiles in an open section (`spread`) keep their full size and gap in all. An
 * open section wider than the row wraps onto lines of its own, so it takes no
 * room from the pile, which is solved against the whole row.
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
/** The thinnest an edge-on divider gets: a 24px target (WCAG 2.5.8) holding a line of sideways 11px lettering. */
export const MIN_DIVIDER_EDGE = 24;
/**
 * A divider's name is written sideways only once its strip is narrower than this: above it the name still wraps across
 * the strip (presentation only; the maths above never reads it).
 */
export const SIDEWAYS_AT = 64;
/**
 * NEO-815: below this a card's own seam (1px) would take half its width or more, so a pile whose cards step by less
 * is drawn as one texture of seams across the whole pile (`.nb-box-cards--dense`), not a seam per card. Presentation
 * only; the maths above never reads it.
 */
export const SEAM_AT = 2;
/**
 * NEO-815: the most lines a row is imagined to still be waiting for when it is drawn (`useBoxStack`). Past this a row
 * is a hairline per card whatever it holds, so more says nothing new.
 */
export const MAX_AHEAD = 5000;
/** A card's step never reaches 0, however many cards stand in a row (it is a fraction of a pixel by then). */
const TINY = 0.01;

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

/** Whether `n` tiles stand in one line as they are. A width that is not a positive number (0, negative, NaN) is not measured yet: it fits. */
export function fits(n: number, width: number): boolean {
  if (!Number.isFinite(width) || width <= 0) return true;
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

/**
 * What the CSS needs: the card advance, the width of each section's front
 * card, the divider's width once the cards are strips (null while the cards
 * still overlap and the dividers are full size), and the gap in front of a
 * divider and a front card (`GAP` until the cards are strips, then it falls to
 * 0 before the front cards narrow).
 */
export interface StackLayout {
  step: number;
  head: number;
  edge: number | null;
  gap: number;
}

/** Rounds down to a hundredth of a pixel, so the sum of the pieces never passes the width. */
const floor2 = (x: number) => Math.floor(x * 100) / 100;

/**
 * Solves a row that does not fit. `spread` is the open section, whose tiles
 * keep their full size.
 */
export function stackLayout(kinds: readonly TileKind[], width: number, spread: Section | null = null): StackLayout {
  const n = kinds.length;
  const inSpread = (i: number) => spread !== null && i >= spread.start && i < spread.end;

  // What stands outside the open section, counted once: the padding and the gap after the section (`rest`), the
  // section's own tiles with the gap before each (`spreadRoom`), and the pile's dividers, front cards and strips.
  let rest = PAD;
  let spreadRoom = 0;
  let dividers = 0;
  let heads = 0;
  let strips = 0;
  let gaps = 0;
  for (let i = 0; i < n; i++) {
    const afterSpread = i > 0 && inSpread(i - 1);
    if (inSpread(i)) {
      spreadRoom += i === 0 ? TILE : FULL;
    } else {
      if (afterSpread) rest += GAP;
      // A divider and a front card carry the gap in front of them (never the row's first tile).
      else if (i > 0 && (kinds[i] === "divider" || kinds[i - 1] === "divider")) gaps += 1;
      if (kinds[i] === "divider") dividers += 1;
      else {
        strips += 1;
        if (i === 0 || kinds[i - 1] === "divider") heads += 1;
      }
    }
  }

  // A section wider than the row wraps onto lines of its own, so it takes none of the row from the pile: it is wider
  // than the row, or it plus the rest of the pile at its least (dividers edge-on, cards a fraction of a pixel) would not fit.
  const sectionWidth = spread === null ? 0 : (spread.end - spread.start) * TILE + (spread.end - spread.start - 1) * GAP;
  const wide =
    spread !== null && (sectionWidth > width - PAD || rest + spreadRoom + dividers * MIN_DIVIDER_EDGE + strips * TINY > width);
  if (!wide) rest += spreadRoom;

  // Overlap: the first tile whole, a card after a card advancing `step`, everything else `FULL`. A wide section's tiles
  // stand on lines of their own and are left out.
  let fixed = PAD + (wide && inSpread(0) ? 0 : TILE);
  let overlapped = 0;
  for (let i = 1; i < n; i++) {
    if (wide && inSpread(i)) continue;
    if (!inSpread(i) && !inSpread(i - 1) && kinds[i] === "card" && kinds[i - 1] === "card") overlapped += 1;
    else fixed += FULL;
  }
  if (overlapped === 0) {
    if (fixed <= width) return { step: FULL, head: TILE, edge: null, gap: GAP };
  } else {
    const step = floor2((width - fixed) / overlapped);
    if (step >= MIN_EDGE) return { step: Math.min(step, FULL), head: TILE, edge: null, gap: GAP };
  }

  // No dividers outside the section: only the cards give, as a fraction. Nothing to overlap means nothing to solve.
  if (dividers === 0) {
    // A wide open section wraps onto lines of its own: leave it out and solve the cards before it against the whole row.
    if (wide) {
      if (strips <= 1) return { step: FULL, head: TILE, edge: null, gap: GAP };
      const step = floor2((width - PAD - TILE) / (strips - 1));
      return { step: Math.max(TINY, Math.min(step, FULL)), head: TILE, edge: null, gap: GAP };
    }
    if (overlapped === 0) return { step: FULL, head: TILE, edge: null, gap: GAP };
    return { step: Math.max(TINY, floor2((width - fixed) / overlapped)), head: TILE, edge: null, gap: GAP };
  }

  // What is left once every card outside the section is a bare strip.
  const base = width - rest - strips * MIN_EDGE;
  // The gaps shrink first: the dividers and front cards stay whole, and the gap takes what is over.
  const gapRoom = base - dividers * TILE - heads * (TILE - MIN_EDGE);
  if (gapRoom >= 0) {
    return { step: MIN_EDGE, head: TILE, edge: TILE, gap: gaps === 0 ? GAP : Math.min(GAP, floor2(gapRoom / gaps)) };
  }
  // The dividers' edge if the strips were all there is, before any clamp.
  const raw = base / dividers;
  // Front cards narrow: the dividers stay whole, and each front card takes its share of what is over.
  if (raw >= TILE) {
    const head = heads === 0 ? MIN_EDGE : Math.min(TILE, MIN_EDGE + floor2((base - dividers * TILE) / heads));
    return { step: MIN_EDGE, head, edge: TILE, gap: 0 };
  }
  // Dividers edge-on.
  if (raw >= MIN_DIVIDER_EDGE) return { step: MIN_EDGE, head: MIN_EDGE, edge: floor2(raw), gap: 0 };
  // Card edges: the dividers hold, and the strips share what is left, as a fraction of a pixel.
  const cardRoom = width - rest - dividers * MIN_DIVIDER_EDGE;
  if (strips === 0) {
    if (cardRoom >= 0) return { step: MIN_EDGE, head: MIN_EDGE, edge: MIN_DIVIDER_EDGE, gap: 0 };
    return { step: MIN_EDGE, head: MIN_EDGE, edge: Math.max(TINY, floor2((width - rest) / dividers)), gap: 0 };
  }
  const step = floor2(cardRoom / strips);
  if (step >= TINY) return { step: Math.min(MIN_EDGE, step), head: Math.min(MIN_EDGE, step), edge: MIN_DIVIDER_EDGE, gap: 0 };
  // Last resort, the cards already at their floor: the dividers go below 24px too, so the row stays one line.
  return { step: TINY, head: TINY, edge: Math.max(TINY, floor2((width - rest - strips * TINY) / dividers)), gap: 0 };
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
