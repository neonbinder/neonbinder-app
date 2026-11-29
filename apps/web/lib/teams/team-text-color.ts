import { contrastRatio, normalizeHexColor } from "@/lib/print/contrast";

/** WCAG 2.2 SC 1.4.3 for text this size. Not a readout, a gate — this is UI. */
export const TEAM_TEXT_MIN_CONTRAST = 4.5;

/**
 * The team's own colour for a piece of text, or null to leave it muted.
 *
 * Primary first, secondary as the fallback, muted when neither clears the floor
 * on `background`. That order is not a nicety: a great many franchises are built
 * on a near-black navy or maroon (the Yankees' #132448 scores about 1.4:1 on a
 * slate-900 row) and their secondary is the pale one precisely because it is
 * what they print the dark on. So the fallback is usually the RIGHT colour for
 * the team as well as the readable one.
 *
 * Colour is never the only carrier: the text reads the same word whichever
 * branch is taken, so a muted label loses decoration and no information (SC
 * 1.4.1). `normalizeHexColor` first, so a stored `#FFF` or an unhashed value is
 * measured and emitted in the same form.
 *
 * One rule for every screen that paints a team's name in its livery (Player,
 * Team and League Management, the MLB suggestion block).
 */
export function teamTextColor(
  colors: { primary?: string; secondary?: string } | undefined,
  background: string,
): string | null {
  for (const candidate of [colors?.primary, colors?.secondary]) {
    if (!candidate) continue;
    const hex = normalizeHexColor(candidate);
    if (!hex) continue;
    const ratio = contrastRatio(hex, background);
    if (ratio !== null && ratio >= TEAM_TEXT_MIN_CONTRAST) return hex;
  }
  return null;
}
