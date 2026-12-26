/**
 * NEO-978 — the one rule that keeps a card's AU chip and its autograph type in
 * step. A card's type (`features.autographed`: On Card or Sticker/Label) says
 * HOW it was signed; the AU chip (`attributes`) says THAT it was signed.
 *
 *   - A known type on a card always means the card is signed: the AU chip is
 *     added in the write that saves the type (`withAutographChip`).
 *   - AU with no known type is a question for the operator (`autographTypeMissing`).
 *     Only a marketplace with a field for the type waits for the answer: eBay.
 *   - Taking AU off takes the type with it (`chipWriteInStep`).
 *
 * A ROW's `autographFormat` is not a card's type: it names the type of cards
 * that are already signed and never signs one (`autographedFromFormat`).
 *
 * Pure: no `ctx`, no imports from the feature modules (they import this).
 */

/**
 * NEO-345: the closed vocabulary of an autograph's FORMAT — the non-"None"
 * values of the `autographed` feature, and the only values a leaf's
 * `autographFormat` may hold.
 */
export const AUTOGRAPH_FORMATS = ["On Card", "Sticker/Label"] as const;
export type AutographFormat = (typeof AUTOGRAPH_FORMATS)[number];

/** The chip of a signed card. */
export const AUTOGRAPH_CHIP = "AU";

export function isAutographFormat(value: unknown): value is AutographFormat {
  return (
    typeof value === "string" &&
    (AUTOGRAPH_FORMATS as ReadonlyArray<string>).includes(value)
  );
}

/**
 * NEO-345: does this card carry the AU (autograph) attribute token? The token
 * is NB's own attribute vocabulary (`cardChecklist.attributes`), case-folded
 * so a stored "au" from an older parse still counts.
 */
export function carriesAutographToken(
  attributes: ReadonlyArray<string> | undefined,
): boolean {
  return (attributes ?? []).some((a) => a.trim().toUpperCase() === AUTOGRAPH_CHIP);
}

/** The two facts the rule reads off a card. */
export type AutographFacts = {
  attributes?: ReadonlyArray<string>;
  features?: Readonly<Record<string, string>>;
};

/**
 * `attributes` with the AU chip a known type calls for; the chips as they are
 * when the type is not known or the chip is already there.
 */
export function withAutographChip(
  attributes: ReadonlyArray<string> | undefined,
  autographed: string | undefined,
): string[] {
  const chips = [...(attributes ?? [])];
  if (isAutographFormat(autographed) && !carriesAutographToken(chips)) chips.push(AUTOGRAPH_CHIP);
  return chips;
}

/** A signed card nobody has said the type of: held from eBay, the one marketplace with a field for it. */
export function autographTypeMissing(card: AutographFacts): boolean {
  return carriesAutographToken(card.attributes) && !isAutographFormat(card.features?.autographed);
}

/** A card with a known type and no AU chip: the state no write may leave behind. */
export function autographChipMissing(card: AutographFacts): boolean {
  return isAutographFormat(card.features?.autographed) && !carriesAutographToken(card.attributes);
}

/**
 * The write `next` replaces a stored card's chips with. Taking AU off clears
 * the type; any other chip write leaves a known type, which still means AU.
 */
export function chipWriteInStep(
  stored: AutographFacts,
  next: ReadonlyArray<string>,
): { attributes: string[]; features?: Record<string, string> } {
  const type = stored.features?.autographed;
  if (!isAutographFormat(type) || carriesAutographToken(next)) return { attributes: [...next] };
  if (!carriesAutographToken(stored.attributes)) {
    return { attributes: withAutographChip(next, type) };
  }
  const features = { ...stored.features };
  delete features.autographed;
  return { attributes: [...next], features };
}
