/**
 * NEO-939 — how far one front's border colour is from a set's confirmed Base
 * scans.
 *
 * The 12 numbers are measured by preprocess (`border_values`): median L, A, B
 * of the left, right, top and bottom edge strips. The distance threshold was
 * tuned on those numbers, so they are only compared here, never recomputed.
 */

const STRIPS = 4;
const CHANNELS = 3;
export const BORDER_VALUE_COUNT = STRIPS * CHANNELS;

/** The median over the four strips of each strip's colour distance. */
export function borderDistance(
  a: ReadonlyArray<number>,
  b: ReadonlyArray<number>,
): number {
  if (a.length !== BORDER_VALUE_COUNT || b.length !== BORDER_VALUE_COUNT) {
    throw new Error(`A border is ${BORDER_VALUE_COUNT} numbers`);
  }
  const strips: number[] = [];
  for (let strip = 0; strip < STRIPS; strip++) {
    let sum = 0;
    for (let i = strip * CHANNELS; i < (strip + 1) * CHANNELS; i++) {
      sum += (a[i] - b[i]) ** 2;
    }
    strips.push(Math.sqrt(sum));
  }
  strips.sort((x, y) => x - y);
  return (strips[1] + strips[2]) / 2;
}

/**
 * The smallest distance to any reference, or `null` when there is none, which
 * is the set having no confirmed Base scan. A reference without its 12 numbers
 * is not one. The caller passes only scans of a different card.
 */
export function smallestBorderDistance(
  card: ReadonlyArray<number>,
  references: ReadonlyArray<ReadonlyArray<number>>,
): number | null {
  let smallest: number | null = null;
  for (const reference of references) {
    if (reference.length !== BORDER_VALUE_COUNT) continue;
    const distance = borderDistance(card, reference);
    if (smallest === null || distance < smallest) smallest = distance;
  }
  return smallest;
}
