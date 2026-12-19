import { attributeLongForm, attributeShownText, cardTypeLongForm, MAPPABLE_CHIP_TOKENS } from "../../convex/lib/cardAttributes";

/**
 * NEO-743 (Jason, 2026-12-07: "Yes, offer chips too") — the chips a card tag
 * may be matched to, as the picker offers them. NEO-915 (interim, assignment 4
 * replaces this picker with a free-text chip field): the server takes any chip
 * of 1 to 4 characters now, so this is only the suggestion list.
 */
export const TAG_CHIP_CHOICES: ReadonlyArray<string> = MAPPABLE_CHIP_TOKENS;

/**
 * The long form the table has no `long` for (the table's `long` leads
 * description lines, so it is not widened for a label). Only RC needs one.
 */
const LONG_FORM_FALLBACK: Record<string, string> = { RC: "Rookie Card" };

/** "Coach (CO)": the chip's long form, then its printed text. A chip with no long form is its text alone. */
export function chipChoiceLabel(chip: string): string {
  const shown = attributeShownText(chip);
  const long = attributeLongForm(chip) ?? cardTypeLongForm(chip) ?? LONG_FORM_FALLBACK[chip.trim().toUpperCase()];
  return long ? `${long} (${shown})` : shown;
}
