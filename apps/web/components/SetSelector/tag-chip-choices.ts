import { attributeLongForm, attributeShownText, MAPPABLE_CHIP_TOKENS } from "../../convex/lib/cardAttributes";
import { chipTargetProblem } from "../../convex/lib/attributeTags";

/**
 * NEO-743 (Jason, 2026-12-07: "Yes, offer chips too") — the chips a card tag
 * may be matched to, as the picker offers them.
 *
 * The list is the server's own allow-list: every token `MAPPABLE_CHIP_TOKENS`
 * names that `chipTargetProblem` accepts, so a chip the server would refuse is
 * never offered and one it newly allows appears with no second list here.
 */
export const TAG_CHIP_CHOICES: ReadonlyArray<string> = MAPPABLE_CHIP_TOKENS.filter(
  (chip) => chipTargetProblem(chip) === null,
);

/**
 * The long form the table has no `long` for (the table's `long` leads
 * description lines, so it is not widened for a label). Only RC needs one.
 */
const LONG_FORM_FALLBACK: Record<string, string> = { RC: "Rookie Card" };

/** "Coach (CO)": the chip's long form, then its printed text. A chip with no long form is its text alone. */
export function chipChoiceLabel(chip: string): string {
  const shown = attributeShownText(chip);
  const long = attributeLongForm(chip) ?? LONG_FORM_FALLBACK[chip.trim().toUpperCase()];
  return long ? `${long} (${shown})` : shown;
}
