/**
 * The characters that hide or reshape text, in one place (NEO-928, N14).
 *
 * Used by the MCP's result sanitizer (convex/mcp/sanitize.ts) to clean what a
 * tool shows a model, and by the answer path (convex/tidyAnswers.ts) to compare
 * a name an agent echoed back with the stored one, which the sanitizer may have
 * cleaned on the way out. Both sides must strip the same set, so there is one.
 *
 *  - Cc  control characters (NUL, escape, the C1 block; also newline and tab)
 *  - Cf  format characters (zero-width space and joiner, bidi overrides and
 *        isolates, the BOM, tag characters)
 *  - Co / Cs  private-use and surrogate code points
 *  - Zl / Zp  the Unicode line and paragraph separators
 *  - variation selectors U+FE00-FE0F and U+E0100-E01EF (all of FE0F goes, so
 *    an emoji loses its presentation choice; harmless)
 *  - Hangul fillers U+115F, U+1160, U+3164, U+FFA0: blank-looking letters
 */

const INVISIBLE =
  /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}\u{115F}\u{1160}\u{3164}\u{FFA0}]/gu;

export function stripInvisible(text: string): string {
  return text.replace(INVISIBLE, "");
}
